// c:\thorgrid-electron\src\server.js
const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const fs = require('fs').promises;
const path = require('path');
const { debounce } = require('lodash');
const config = require('./config');
const { DiceRoll } = require('@dice-roller/rpg-dice-roller');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
    cors: {
        origin: (origin, callback) => {
            // Allow requests from same origin, file:// (for Electron), and explicit http/https
            const allowed = !origin || origin === 'null' || origin.startsWith('http:') || origin.startsWith('https:') || origin.startsWith('file:');
            if (allowed) {
                // console.log(`CORS check - Allowed Origin: ${origin}`); // Uncomment for verbose logging
                callback(null, true);
            } else {
                console.warn(`CORS check - Denied Origin: ${origin}`);
                callback(new Error('Not allowed by CORS'));
            }
        },
        methods: ['GET', 'POST', 'OPTIONS'],
        credentials: true
    },
    serveClient: true, // Serve the socket.io client library
    pingInterval: 25000,
    pingTimeout: 20000,
    transports: ['websocket', 'polling'],
    maxHttpBufferSize: 1e8
});

				// --- Collision Detection Helper ---
                // Checks if a token at a proposed position (newX, newY) collides with walls or goes out of bounds
                function isCollision(newX, newY, token, walls, gridWidth, gridHeight) {
                    const tokenSize = token.size || 1; // Default to size 1 if undefined

                    // Check if any cell the token would occupy is out of bounds or a wall
                    for (let dy = 0; dy < tokenSize; dy++) {
                        for (let dx = 0; dx < tokenSize; dx++) {
                            const checkX = newX + dx;
                            const checkY = newY + dy;

                            // Check out of bounds
                            if (checkX < 0 || checkX >= gridWidth || checkY < 0 || checkY >= gridHeight) {
                                // return true; // We already clamp to bounds before calling this in client move,
                                              // but checking here is good for server-side validation.
                                              // Let's return false for out-of-bounds here, as clamping handles that.
                                              // Collision specifically means hitting a wall *within* bounds.
                                continue; // Skip this cell check if out of bounds, rely on clamping to prevent OOB moves
                            }

                            // Check for wall collision at this cell
                            // Ensure walls[checkY] exists before accessing walls[checkY][checkX]
                            if (walls[checkY] && walls[checkY][checkX] === 1) {
                                return true; // Collision detected!
                            }
                        }
                    }

                    return false; // No collision detected in the proposed new position
                }

// --- Slide-along-walls step helper (v3.4.3) ---
// Pure function: given a token and an intended destination, returns
// the next single cell the token should move to, or null to stay put.
// Try order, each candidate in bounds and checked with
// `isCollisionFn` (the existing wall check):
//   1. the diagonal step (one cell in both x and y), if both directions
//      are non-zero — so diagonal movement in open space is unchanged;
//   2. only if the diagonal is blocked, the X-only step;
//   3. only if that is blocked too, the Y-only step.
// A token dragged diagonally along a wall or toward a 1-cell doorway
// therefore slides along the wall / into the doorway instead of
// sticking on the wall corner, and no step can ever land on a wall
// cell: every candidate is collision-checked. The server stays
// authoritative — this is the same check the old diagonal-only step
// used, just with axis fallbacks. `isCollisionFn` is passed in so this
// function touches no globals and can be tested on its own.
function nextSlideStep(token, destX, destY, walls, gridWidth, gridHeight, isCollisionFn) {
    const tokenSize = token.size || 1;
    const maxX = gridWidth - tokenSize;
    const maxY = gridHeight - tokenSize;
    const clampedDestX = Math.max(0, Math.min(destX, maxX));
    const clampedDestY = Math.max(0, Math.min(destY, maxY));
    if (token.x === clampedDestX && token.y === clampedDestY) return null;
    const stepX = Math.sign(clampedDestX - token.x);
    const stepY = Math.sign(clampedDestY - token.y);
    const candidates = [];
    if (stepX !== 0 && stepY !== 0) candidates.push({ x: token.x + stepX, y: token.y + stepY });
    if (stepX !== 0) candidates.push({ x: token.x + stepX, y: token.y });
    if (stepY !== 0) candidates.push({ x: token.x, y: token.y + stepY });
    for (const candidate of candidates) {
        // isCollision() treats out-of-bounds cells as non-colliding, so
        // the explicit bounds check here is what keeps a token inside
        // the grid.
        if (candidate.x < 0 || candidate.x > maxX || candidate.y < 0 || candidate.y > maxY) continue;
        if (!isCollisionFn(candidate.x, candidate.y, token, walls, gridWidth, gridHeight)) {
            return candidate;
        }
    }
    return null;
}

// Serve static files from 'public'
app.use(express.static(path.join(__dirname, 'public')));

// Serve the main HTML file for the root route
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'multitg.html'));
});

// Log requests for debugging (optional)
// app.use((req, res, next) => {
//     console.log(`Request: ${req.method} ${req.url}`);
//     next();
// });

// Define paths and state early
// const publicPath = path.join(__dirname, 'public'); // This variable isn't used, can be removed if preferred

// --- State File Path Logic ---
// Use USER_DATA_PATH provided by Electron main process, fallback to local 'data' directory
const userDataPath = process.env.USER_DATA_PATH || path.join(__dirname, '..', 'data');
const stateFileName = 'gameState.json';
const stateFilePath = path.join(userDataPath, stateFileName);
//console.log(`State file path configured: ${stateFilePath}`);

async function ensureStateDirExists() {
    try {
        await fs.mkdir(path.dirname(stateFilePath), { recursive: true });
    } catch (err) {
        if (err.code !== 'EEXIST') {
            console.error(`Error creating directory for state file (${path.dirname(stateFilePath)}):`, err);
            // In a production app, you might want to handle this more severely
        }
    }
}
// Call immediately to ensure dir exists on startup
ensureStateDirExists();
// --- End State File Path Logic ---

// Game state - This object is saved and loaded
let gameState = {
    tokens: [],
    walls: [],
    backgroundImageUrl: '',
    gridSize: { width: 40, height: 30 },
    viewState: { scale: 1, panX: 0, panY: 0 },
    isGridVisible: true,
    isMapFullyVisible: false,
    // +++ ADD THIS SECTION +++
    initiativeTracker: {
        tokenOrder: [], // Array of { tokenId, initiative } sorted
        currentIndex: -1, // Index of the token whose turn it is
        roundCount: 0
    },
};

// In-memory tracking of connected clients
let connectedDMs = new Set(); // Set of socket IDs for DMs
let connectedPlayers = new Map(); // Map of socket ID -> username

// State normalization function (moved outside load/save for reuse)
function normalizeWalls(wallsData, width, height) {
    // Ensure width and height are positive integers
    const validWidth = Math.max(1, Math.floor(width || 1));
    const validHeight = Math.max(1, Math.floor(height || 1));

    // Create a new 2D array filled with 0s for the target size
    const normalized = Array(validHeight).fill(null).map(() => Array(validWidth).fill(0));

    if (wallsData && Array.isArray(wallsData)) {
        // Copy existing wall data up to the bounds of the new size
        for (let y = 0; y < Math.min(validHeight, wallsData.length); y++) {
            if (wallsData[y] && Array.isArray(wallsData[y])) {
                for (let x = 0; x < Math.min(validWidth, wallsData[y].length); x++) {
                    // Ensure the value is strictly 1, otherwise default to 0
                    normalized[y][x] = wallsData[y][x] === 1 ? 1 : 0;
                }
            }
            // If a row is invalid or missing, the corresponding row in 'normalized' remains 0s
        }
    } else if (wallsData) {
        // If wallsData exists but isn't an array
        console.warn("normalizeWalls: wallsData is not an array. Initializing empty walls.");
    }
    // If wallsData is null/undefined, the array initialized with 0s is returned

    return normalized;
}

// --- Batch token placement helpers (v3.4.2) ---
// A cell is free for a token only if the token's whole footprint fits
// inside the grid, touches no wall, and overlaps no existing token
// (including copies already placed in the same batch).
function isCellFreeForToken(x, y, size, occupiedCells) {
    const width = gameState.gridSize.width;
    const height = gameState.gridSize.height;
    if (x < 0 || y < 0 || x + size > width || y + size > height) {
        return false;
    }
    // isCollision() treats out-of-bounds cells as non-colliding, so the
    // explicit bounds check above is what keeps a token inside the grid.
    if (isCollision(x, y, { size }, gameState.walls, width, height)) {
        return false;
    }
    for (let dy = 0; dy < size; dy++) {
        for (let dx = 0; dx < size; dx++) {
            if (occupiedCells.has(`${x + dx},${y + dy}`)) {
                return false;
            }
        }
    }
    return true;
}

// Find the nearest free cell to (startX, startY) for a token of `size`,
// searching in expanding Chebyshev rings (the spawn cell itself first,
// then the 8 cells around it, then the next ring, ...). `extraTokens`
// are tokens placed earlier in the same batch and count as occupied.
// Returns { x, y } or null when no free cell exists anywhere on the grid.
function findFreeCell(startX, startY, size, extraTokens) {
    const occupiedCells = new Set();
    const allTokens = gameState.tokens.concat(extraTokens || []);
    for (const token of allTokens) {
        const tokenSize = token.size || 1;
        for (let dy = 0; dy < tokenSize; dy++) {
            for (let dx = 0; dx < tokenSize; dx++) {
                occupiedCells.add(`${token.x + dx},${token.y + dy}`);
            }
        }
    }
    const maxRing = Math.max(gameState.gridSize.width, gameState.gridSize.height);
    for (let ring = 0; ring <= maxRing; ring++) {
        for (let dy = -ring; dy <= ring; dy++) {
            for (let dx = -ring; dx <= ring; dx++) {
                if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
                const x = startX + dx;
                const y = startY + dy;
                if (isCellFreeForToken(x, y, size, occupiedCells)) {
                    return { x, y };
                }
            }
        }
    }
    return null;
}

// Build a server-side token from client-supplied data, exactly as the
// original addToken handler did (same defaults, same server-generated id,
// same DM-only maxHP/hp handling). x/y must already be a free cell.
function buildToken(tokenData, role, username, x, y) {
    return {
        ...tokenData, // Includes name, size, rotation, image/color, isMinion
        id: `${Date.now()}_${Math.random().toString(36).substr(2, 9)}`, // Generate unique ID on server
        owner: username, // Set owner based on logged-in user
        parentOwner: tokenData.isMinion ? username : null, // Set parent owner if it's a minion

        // Ensure default numeric/boolean values if not provided by client or are invalid
        x: x,
        y: y,
        size: Number.isFinite(tokenData.size) && tokenData.size > 0 ? Number(tokenData.size) : 1,
        rotation: Number.isFinite(tokenData.rotation) ? Number(tokenData.rotation) % 360 : 0,
        maxHP: role === 'dm' && Number.isFinite(tokenData.maxHP) ? Number(tokenData.maxHP) : 0, // Only DM sets maxHP
        hp: role === 'dm' && Number.isFinite(tokenData.hp) ? Number(tokenData.hp) : 0,         // Only DM sets hp
        initiative: Number.isFinite(tokenData.initiative) ? Number(tokenData.initiative) : 0,
        ac: Number.isFinite(tokenData.ac) ? Number(tokenData.ac) : 0,
        sightRadius: Number.isFinite(tokenData.sightRadius) ? Number(tokenData.sightRadius) : 0,
        isLightSource: Boolean(tokenData.isLightSource),
        brightRange: Number.isFinite(tokenData.brightRange) ? Number(tokenData.brightRange) : 0,
        dimRange: Number.isFinite(tokenData.dimRange) ? Number(tokenData.dimRange) : 0,
        name: tokenData.name && tokenData.name.trim() !== '' ? tokenData.name.trim() : (username ? `${username}'s Token` : 'Unnamed Token'), // Default name

        // Image/color handling - client sends imageUrl or backgroundColor
        imageUrl: tokenData.imageUrl || null,
        imageFilename: tokenData.imageFilename || null,
        backgroundColor: tokenData.backgroundColor || null
    };
}

// Validate/normalize an initiative tracker loaded from disk or an import.
// Returns a safe default ({ tokenOrder: [], currentIndex: -1, roundCount: 0 })
// when the input is missing or malformed, so a bad/old save can never crash
// combat or resurrect a stale turn order.
function normalizeInitiativeTracker(trackerData) {
    const defaults = { tokenOrder: [], currentIndex: -1, roundCount: 0 };
    if (!trackerData || typeof trackerData !== 'object') {
        return defaults;
    }
    return {
        tokenOrder: Array.isArray(trackerData.tokenOrder)
            ? trackerData.tokenOrder
                .filter(entry => entry && typeof entry === 'object' && typeof entry.tokenId === 'string')
                .map(entry => ({
                    tokenId: entry.tokenId,
                    initiative: Number.isFinite(entry.initiative) ? Number(entry.initiative) : 0
                }))
            : [],
        currentIndex: Number.isFinite(trackerData.currentIndex) ? Math.floor(trackerData.currentIndex) : -1,
        roundCount: Number.isFinite(trackerData.roundCount) ? Math.floor(trackerData.roundCount) : 0
    };
}

// Initialize walls on startup if needed (will be overwritten by loadState if file exists)
function initializeWalls() {
    const { width, height } = gameState.gridSize;
     // Only re-initialize if gameState.walls is null or not an array
    if (!Array.isArray(gameState.walls)) {
         gameState.walls = normalizeWalls([], width, height);
    } else {
         // Even if it's an array, normalize it to the current grid size
         gameState.walls = normalizeWalls(gameState.walls, width, height);
    }
    console.log(`Walls normalized for size ${width}x${height}`);
}


async function loadState() {
    try {
        await ensureStateDirExists(); // Ensure directory exists before reading
        const data = await fs.readFile(stateFilePath, 'utf8');
        const parsed = JSON.parse(data);

        // Load specific properties, providing defaults if missing
        gameState.tokens = Array.isArray(parsed.tokens) ? parsed.tokens : [];
        // Normalize walls based on potentially loaded gridSize
        gameState.gridSize = parsed.gridSize || { width: 40, height: 30 };
        gameState.walls = normalizeWalls(parsed.walls, gameState.gridSize.width, gameState.gridSize.height);
        gameState.backgroundImageUrl = parsed.backgroundImageUrl || '';
        gameState.isGridVisible = parsed.isGridVisible !== undefined ? parsed.isGridVisible : true;
		gameState.isMapFullyVisible = parsed.isMapFullyVisible !== undefined ? parsed.isMapFullyVisible : false; // NEW: Load state for toggle

        // Load view state if present, otherwise use defaults
        gameState.viewState = parsed.viewState || { scale: 1, panX: 0, panY: 0 };

        // Load the initiative tracker if present, otherwise start with no combat.
        // (Previously this was saved but never restored, so combat reset on restart.)
        gameState.initiativeTracker = normalizeInitiativeTracker(parsed.initiativeTracker);


        // Ensure tokens have necessary default properties if missing from loaded state (for backwards compatibility)
        gameState.tokens = gameState.tokens.map(token => ({
            ...token,
             // Add defaults for new properties if loading older state files
             maxHP: token.maxHP !== undefined ? token.maxHP : 0,
             hp: token.hp !== undefined ? token.hp : 0,
             initiative: token.initiative !== undefined ? token.initiative : 0,
             ac: token.ac !== undefined ? token.ac : 0,
             rotation: token.rotation !== undefined ? token.rotation : 0,
             sightRadius: token.sightRadius !== undefined ? token.sightRadius : 0, // Ensure sightRadius exists
             isLightSource: Boolean(token.isLightSource), // Ensure isLightSource exists and is boolean
             brightRange: token.brightRange !== undefined ? token.brightRange : 0, // Ensure brightRange exists
             dimRange: token.dimRange !== undefined ? token.dimRange : 0,         // Ensure dimRange exists
             isMinion: token.isMinion !== undefined ? token.isMinion : false,
             owner: token.owner || null,
             parentOwner: token.parentOwner || null,
             size: Number.isFinite(token.size) && token.size > 0 ? token.size : 1, // Ensure size is valid number
        }));


        console.log(`State loaded successfully from ${stateFilePath}`);
        console.log(`Loaded gridSize: ${gameState.gridSize.width}x${gameState.gridSize.height}`);
        console.log(`Loaded ${gameState.tokens.length} tokens.`);
		
    } catch (err) {
        if (err.code === 'ENOENT') {
            console.log(`No saved state file found at ${stateFilePath}. Initializing default state.`);
        } else {
            console.error(`Error loading state from ${stateFilePath}:`, err.message);
        }
        // Initialize default state parts if load failed or no file
        gameState = {
            tokens: [],
            walls: normalizeWalls([], gameState.gridSize.width, gameState.gridSize.height), // Ensure walls are initialized for default/loaded size
            backgroundImageUrl: '',
            gridSize: gameState.gridSize || { width: 40, height: 30 }, // Keep size if it was loaded
            viewState: { scale: 1, panX: 0, panY: 0 },
            isGridVisible: true,
			isMapFullyVisible: false, // NEW: Default state for toggle
            initiativeTracker: { tokenOrder: [], currentIndex: -1, roundCount: 0 },
        };
         console.log("Initialized default state.");
    }
    // Ensure walls are normalized again just in case 
     gameState.walls = normalizeWalls(gameState.walls, gameState.gridSize.width, gameState.gridSize.height);
}

// Save state function with debouncing
const saveStateDebounced = debounce(async () => {
    try {
        await ensureStateDirExists(); // Ensure directory exists before writing
        // Ensure walls are normalized to current size before saving
        gameState.walls = normalizeWalls(gameState.walls, gameState.gridSize.width, gameState.gridSize.height);
        await fs.writeFile(stateFilePath, JSON.stringify(gameState, null, 2));
        console.log(`Game state saved successfully (autosave) to ${stateFilePath}`);
        // io.emit('saveSuccess', 'Game state saved successfully (autosave).'); // Avoid spamming notifications for autosave
    } catch (err) {
        console.error(`Error saving state (autosave) to ${stateFilePath}:`, err.message);
        // io.emit('error', 'Failed to save game state (autosave).'); // Avoid spamming errors
    }
}, 5000); // 5 seconds debounce

// Save state function for manual saves
async function saveStateImmediate() {
    try {
        await ensureStateDirExists();
        // Ensure walls are normalized to current size before saving
        gameState.walls = normalizeWalls(gameState.walls, gameState.gridSize.width, gameState.gridSize.height);
        await fs.writeFile(stateFilePath, JSON.stringify(gameState, null, 2));
        console.log(`Game state saved successfully (manual) to ${stateFilePath}`);
        io.emit('saveSuccess', 'Game state saved successfully (manual).');
    } catch (err) {
        console.error(`Error saving state (manual) to ${stateFilePath}:`, err.message);
        io.emit('error', 'Failed to save game state (manual).');
    }
}

// Periodic save interval (in addition to debounced saves)
// This acts as a safety net for state changes that might not trigger debounced save (e.g., app close)
setInterval(async () => {
    try {
        await ensureStateDirExists();
        gameState.walls = normalizeWalls(gameState.walls, gameState.gridSize.width, gameState.gridSize.height);
        await fs.writeFile(stateFilePath, JSON.stringify(gameState, null, 2));
        console.log(`Game state saved successfully (periodic) to ${stateFilePath}`);
    } catch (err) {
        console.error(`Error saving state (periodic) to ${stateFilePath}:`, err.message);
    }
}, 300000); // 5 minutes (300 * 1000 ms)

// --- Helper Functions for Socket Handlers ---
function getUsernameFromSocket(socket) {
    return connectedPlayers.get(socket.id) || 'Unknown User';
}

function roleFromSocket(socket) {
    return connectedDMs.has(socket.id) ? 'dm' : 'player';
}

// --- Socket.IO Handlers ---
io.on('connection', (socket) => {
    console.log('Client connected:', socket.id, 'Origin:', socket.handshake.headers.origin);

    socket.on('login', ({ role, username }) => {
        const trimmedUsername = username ? username.trim() : '';
        console.log(`Client ${socket.id} attempting login as ${role} with username "${trimmedUsername}"`);

        if (!trimmedUsername || typeof trimmedUsername !== 'string') {
            socket.emit('error', 'Invalid username');
            console.warn(`Client ${socket.id} login failed: Invalid username.`);
            return;
        }

        // Check if the desired username is already in use by a *different* active socket ID
        const usernameIsTakenByOther = Array.from(connectedPlayers.entries())
            .some(([id, name]) => name === trimmedUsername && id !== socket.id);

        if (usernameIsTakenByOther) {
            socket.emit('error', 'Username already in use');
            console.warn(`Client ${socket.id} login failed: Username "${trimmedUsername}" already in use.`);
            return;
        }

        // Single-DM rule (v3.4.2): only the first DM gets the slot. A second
        // login as DM is rejected while one is connected. The same socket
        // re-logging in (e.g. after a reconnect) is allowed through, and
        // the slot frees itself when the DM disconnects (see disconnect
        // handler, which removes the socket from connectedDMs).
        if (role === 'dm' && connectedDMs.size > 0 && !connectedDMs.has(socket.id)) {
            socket.emit('error', 'A DM is already in this session');
            console.warn(`Client ${socket.id} login failed: DM slot already taken.`);
            return;
        }

        // If we reach here, the username is either new or belongs to this socket (e.g., reconnect)

        // If the username was previously used by *this* socket ID, clean up the old entry first
        // (Should be handled by disconnect, but belt+suspenders)
        // Find if this socket ID had a different username before
         if (connectedPlayers.has(socket.id) && connectedPlayers.get(socket.id) !== trimmedUsername) {
              console.log(`Client ${socket.id} changing username from "${connectedPlayers.get(socket.id)}" to "${trimmedUsername}"`);
         }


        // Assign role
        if (role === 'dm') {
            connectedDMs.add(socket.id);
        } else {
             // Ensure they are not in the DM set if they login as player
             connectedDMs.delete(socket.id);
        }

        // Store the username for this socket, overwriting any previous one
        connectedPlayers.set(socket.id, trimmedUsername);
        console.log(`Client ${socket.id} logged in successfully as ${role} with username "${trimmedUsername}"`);

        // Send initial state
        // We send the entire gameState object (excluding in-memory player list)
        const stateToSend = { ...gameState };
        // We don't need to send the view state back on init, client manages its own view.
        // But we included it in the save format, so it will be part of fullStateUpdate/import.
        // Delete it from the *initial* send if you want to force client view reset on fresh connect.
        // For now, let's keep it consistent with the save format and send it.


        socket.emit('init', stateToSend);

        // Confirm role assignment to client
        socket.emit('roleAssigned', { role: roleFromSocket(socket), username: trimmedUsername });

        // Broadcast list of *usernames* to all clients (including the sender)
        io.emit('clients', Array.from(connectedPlayers.values()));

    });

    socket.on('addToken', (tokenData) => {
        const role = roleFromSocket(socket);
        const username = getUsernameFromSocket(socket);

        // Only allow DM or a logged-in player to add a token
        if (role === 'dm' || username) {
            // Server-side validation for position bounds (optional but good)
            const size = Number.isFinite(tokenData.size) && tokenData.size > 0 ? Number(tokenData.size) : 1;
            const maxX = gameState.gridSize.width - size;
            const maxY = gameState.gridSize.height - size;
            const requestedX = Number.isFinite(tokenData.x) ? Number(tokenData.x) : Math.floor(gameState.gridSize.width / 2);
            const requestedY = Number.isFinite(tokenData.y) ? Number(tokenData.y) : Math.floor(gameState.gridSize.height / 2);
            const clampedX = Math.max(0, Math.min(requestedX, maxX));
            const clampedY = Math.max(0, Math.min(requestedY, maxY));

            // Never drop a token on a wall or on top of another token:
            // the requested cell first, then the nearest free cell.
            const freeCell = findFreeCell(clampedX, clampedY, size, []);
            if (!freeCell) {
                socket.emit('error', 'No free space to place token.');
                console.warn(`Client ${socket.id} attempted to add token with no free space nearby.`);
                return;
            }

            const newToken = buildToken(tokenData, role, username, freeCell.x, freeCell.y);

            gameState.tokens.push(newToken);
            console.log(`Token added by "${username}" (${role}): "${newToken.name}" (ID: ${newToken.id})`);
            io.emit('updateTokens', gameState.tokens); // Broadcast the updated list of tokens
            saveStateDebounced(); // Auto-save state after change
        } else {
             socket.emit('error', 'Authentication required or role mismatch to add tokens.');
             console.warn(`Client ${socket.id} attempted to add token without login or proper role.`);
        }
    });

    // --- Batch token adding (v3.4.2) ---
    // Adds `count` copies of `base` in one go: one broadcast, one autosave.
    // Copies are numbered ("Zombie 1", "Zombie 2", ...) and each is placed
    // on the nearest free cell to the requested spawn, so a batch never
    // stacks tokens, never drops one on a wall, and never traps one.
    socket.on('addTokens', ({ base, count } = {}) => {
        const role = roleFromSocket(socket);
        const username = getUsernameFromSocket(socket);

        // Same auth as addToken: DM or a logged-in player
        if (!(role === 'dm' || username)) {
            socket.emit('error', 'Authentication required or role mismatch to add tokens.');
            console.warn(`Client ${socket.id} attempted to add tokens without login or proper role.`);
            return;
        }

        if (!base || typeof base !== 'object') {
            socket.emit('error', 'Invalid token data.');
            return;
        }

        // Clamp count to 1-10 (bad input defaults to 1)
        let wanted = Math.floor(Number(count));
        if (!Number.isFinite(wanted)) wanted = 1;
        wanted = Math.max(1, Math.min(10, wanted));

        const size = Number.isFinite(base.size) && base.size > 0 ? Number(base.size) : 1;
        const maxX = gameState.gridSize.width - size;
        const maxY = gameState.gridSize.height - size;
        const requestedX = Number.isFinite(base.x) ? Number(base.x) : Math.floor(gameState.gridSize.width / 2);
        const requestedY = Number.isFinite(base.y) ? Number(base.y) : Math.floor(gameState.gridSize.height / 2);
        const spawnX = Math.max(0, Math.min(requestedX, maxX));
        const spawnY = Math.max(0, Math.min(requestedY, maxY));

        // Base name, using the same default rule as addToken
        const baseName = base.name && base.name.trim() !== '' ? base.name.trim() : (username ? `${username}'s Token` : 'Unnamed Token');

        const placed = [];
        for (let i = 0; i < wanted; i++) {
            const copyData = {
                ...base,
                // Number every copy when adding more than one
                name: wanted > 1 ? `${baseName} ${i + 1}` : baseName
            };
            const freeCell = findFreeCell(spawnX, spawnY, size, placed);
            if (!freeCell) {
                // No free cell for this copy: skip it, keep the rest.
                console.log(`Batch add: no free cell for copy ${i + 1} of ${wanted} ("${copyData.name}"), skipping.`);
                continue;
            }
            placed.push(buildToken(copyData, role, username, freeCell.x, freeCell.y));
        }

        if (placed.length === 0) {
            socket.emit('error', 'No free space to place tokens.');
            console.warn(`Client ${socket.id} attempted to add ${wanted} tokens with no free space nearby.`);
            return;
        }

        for (const token of placed) {
            gameState.tokens.push(token);
        }
        console.log(`${placed.length} token(s) added by "${username}" (${role}): ${placed.map(t => `"${t.name}"`).join(', ')}`);
        io.emit('updateTokens', gameState.tokens); // One broadcast for the whole batch
        saveStateDebounced(); // One autosave for the whole batch

        if (placed.length < wanted) {
            socket.emit('saveSuccess', `Added ${placed.length} of ${wanted} tokens — no free space nearby for the rest.`);
        }
    });

    // --- Modified moveToken handler ---
    // Now receives rotation from client move events
    socket.on('moveToken', ({ tokenId, x, y, rotation }) => {
        const role = roleFromSocket(socket);
        const username = getUsernameFromSocket(socket);
        const token = gameState.tokens.find(t => t.id === tokenId);

        // Check if token exists AND if user is DM OR owns/parents the token
        if (token && (role === 'dm' || token.owner === username || (token.isMinion && token.parentOwner === username))) {
            // Ensure position and rotation are valid numbers
            const requestedX = Number.isFinite(x) ? Number(x) : token.x; // Client's requested X
            const requestedY = Number.isFinite(y) ? Number(y) : token.y; // Client's requested Y
            const newRotation = Number.isFinite(rotation) ? Number(rotation) % 360 : token.rotation;

            // --- SERVER-SIDE SINGLE-STEP & COLLISION CHECK (v3.4.3) ---
            // One step from the token's *current* server position towards
            // the client's *requested* position, via nextSlideStep:
            // diagonal first, then X-only, then Y-only — each one cell,
            // in bounds, and collision-checked. A diagonal request into
            // a wall corner therefore slides along the wall / through a
            // doorway instead of being blocked outright, and no step can
            // ever land on a wall cell.
            const step = nextSlideStep(token, requestedX, requestedY, gameState.walls, gameState.gridSize.width, gameState.gridSize.height, isCollision);
            const serverTargetX = step ? step.x : token.x;
            const serverTargetY = step ? step.y : token.y;

            // No free step, but the (clamped) destination differs from
            // where the token is: every candidate step is blocked.
            const tokenSizeForClamp = token.size || 1;
            const clampedRequestedX = Math.max(0, Math.min(requestedX, gameState.gridSize.width - tokenSizeForClamp));
            const clampedRequestedY = Math.max(0, Math.min(requestedY, gameState.gridSize.height - tokenSizeForClamp));
            if (!step && (token.x !== clampedRequestedX || token.y !== clampedRequestedY)) {
                // Every candidate step is blocked: log it and DO NOT
                // update state or broadcast.
                console.log(`Server: Collision detected for token ${tokenId} ("${token.name}") at [${requestedX}, ${requestedY}]. Move blocked.`);
                return; // Stop processing this move request
            }
            // If we reach here, the single step move is valid (or client requested no change)

            // Update token position on the server state to the valid single step target
            // Only update if position or rotation actually changed from the *original* server state
            // Check against the original token.x/y just to avoid unnecessary updates if the single-step didn't move it.
            if (token.x !== serverTargetX || token.y !== serverTargetY || token.rotation !== newRotation) {
                token.x = serverTargetX; // Update to the validated single step
                token.y = serverTargetY; // Update to the validated single step
                token.rotation = newRotation; // Update rotation (client sends this regardless of move)
                // console.log(`Server: Token moved: "${token.name}" (ID: ${tokenId}) to [${token.x}, ${token.y}], Rot: ${token.rotation}`); // COMMENTED OUT
                // Delta broadcast: only the moved token's position/rotation.
                // The full tokens array (including base64 image data) is NOT
                // re-sent on every drag step; clients sync fully via
                // init / fullStateUpdate / updateTokens when needed.
                io.emit('updateToken', { tokenId: token.id, x: token.x, y: token.y, rotation: token.rotation });
                saveStateDebounced(); // Auto-save state after change
            }

        } else {
             // Optional: Log unauthorized move attempts
             // console.warn(`Server: Client ${socket.id} attempted unauthorized move of token ${tokenId}.`);
        }
    });

    socket.on('removeToken', (tokenId) => {
		if (roleFromSocket(socket) === 'dm') {
			const initialTokenCount = gameState.tokens.length;
			gameState.tokens = gameState.tokens.filter(t => t.id !== tokenId);
			if (gameState.tokens.length < initialTokenCount) {
				console.log(`Token removed: ${tokenId} by DM "${getUsernameFromSocket(socket)}"`);
				io.emit('updateTokens', gameState.tokens); // Broadcast the updated list

				// +++ START OF NEW LOGIC +++
				// If combat is active, remove the token from the turn order.
				const trackerIndex = gameState.initiativeTracker.tokenOrder.findIndex(t => t.tokenId === tokenId);
				if (trackerIndex > -1) {
					gameState.initiativeTracker.tokenOrder.splice(trackerIndex, 1);
					
					// If the removed token's turn was active, we just stay on the same index,
					// which will now point to the *next* person in the list.
					// However, if we removed someone *before* the current turn, we need to shift the index back.
					if (trackerIndex < gameState.initiativeTracker.currentIndex) {
						gameState.initiativeTracker.currentIndex--;
					}
					
					// If the list is now empty, end combat.
					if (gameState.initiativeTracker.tokenOrder.length === 0) {
						gameState.initiativeTracker.currentIndex = -1;
						gameState.initiativeTracker.roundCount = 0;
					} 
					// If the index is now out of bounds (e.g. last person was removed), loop to the start.
					else if (gameState.initiativeTracker.currentIndex >= gameState.initiativeTracker.tokenOrder.length) {
						gameState.initiativeTracker.currentIndex = 0;
						gameState.initiativeTracker.roundCount++;
					}

					io.emit('updateInitiativeTracker', gameState.initiativeTracker);
				}
				// +++ END OF NEW LOGIC +++

				saveStateDebounced(); // Auto-save state after change
			} else {
				 console.warn(`DM "${getUsernameFromSocket(socket)}" attempted to remove non-existent token ${tokenId}.`);
			}
		} else {
			 socket.emit('error', 'Only the DM can remove tokens.');
			 console.warn(`Client ${socket.id} attempted unauthorized token removal.`);
		}
	});

    socket.on('updateWalls', (newWalls) => {
        if (roleFromSocket(socket) === 'dm') {
            // Ensure newWalls is an array before processing
            if (Array.isArray(newWalls)) {
                gameState.walls = normalizeWalls(newWalls, gameState.gridSize.width, gameState.gridSize.height);
                console.log(`Walls updated by DM "${getUsernameFromSocket(socket)}"`);
                io.emit('updateWalls', gameState.walls); // Broadcast the updated walls array
                saveStateDebounced(); // Auto-save state after change
            } else {
                 console.warn(`DM "${getUsernameFromSocket(socket)}" sent invalid wall data.`);
            }
        } else {
             socket.emit('error', 'Only the DM can update walls.');
             console.warn(`Client ${socket.id} attempted unauthorized wall update.`);
        }
    });

    socket.on('updateGridVisibility', (isGridVisible) => {
        if (roleFromSocket(socket) === 'dm') {
            gameState.isGridVisible = Boolean(isGridVisible); // Ensure boolean
            console.log(`Grid visibility set to ${gameState.isGridVisible} by DM "${getUsernameFromSocket(socket)}"`);
            io.emit('updateGridVisibility', gameState.isGridVisible); // Broadcast the visibility state
            saveStateDebounced(); // Auto-save state after change
        } else {
             socket.emit('error', 'Only the DM can toggle grid visibility.');
             console.warn(`Client ${socket.id} attempted unauthorized grid visibility toggle.`);
        }
    });

    socket.on('updateBackground', (url) => {
        if (roleFromSocket(socket) === 'dm') {
            gameState.backgroundImageUrl = url || ''; // Ensure it's a string or empty
            console.log(`Background updated by DM "${getUsernameFromSocket(socket)}"`);
            io.emit('updateBackground', gameState.backgroundImageUrl); // Broadcast the background URL
            saveStateDebounced(); // Auto-save state after change
        } else {
             socket.emit('error', 'Only the DM can change the background.');
             console.warn(`Client ${socket.id} attempted unauthorized background update.`);
        }
    });

    socket.on('updateGridSize', ({ width, height }) => {
		if (roleFromSocket(socket) === 'dm') {
			const newWidth = Math.max(1, Math.floor(Number(width)));
			const newHeight = Math.max(1, Math.floor(Number(height)));

			// --- Added Min/Max Validation for customGrid ---
			const minSize = 5;  // Consistent with client
			const maxSize = 500; // Consistent with client
			if (newWidth < minSize || newWidth > maxSize || newHeight < minSize || newHeight > maxSize) {
				socket.emit('error', `Invalid grid size. Dimensions must be between ${minSize} and ${maxSize}.`);
				console.warn(`DM "${getUsernameFromSocket(socket)}" attempted invalid grid size: ${newWidth}x${newHeight}`);
				return; // Stop processing
			}
			// --- End Validation ---


			// Only update if size is actually different
			if (gameState.gridSize.width !== newWidth || gameState.gridSize.height !== newHeight) {
				gameState.gridSize = { width: newWidth, height: newHeight };
				gameState.walls = normalizeWalls(gameState.walls, newWidth, newHeight);
				console.log(`Grid size updated to ${newWidth}x${newHeight} by DM "${getUsernameFromSocket(socket)}"`);
				io.emit('updateGridSize', gameState.gridSize); // Broadcast the new size
				io.emit('updateWalls', gameState.walls); // Broadcast normalized walls
				saveStateDebounced();
			}
		} else {
			 socket.emit('error', 'Only the DM can change the grid size.');
			 console.warn(`Client ${socket.id} attempted unauthorized grid size change.`);
		}
	});

    socket.on('saveState', () => {
        if (roleFromSocket(socket) === 'dm') {
            saveStateImmediate(); // Manual save
        } else {
             socket.emit('error', 'Only the DM can manually save the state.');
        }
    });

    // --- Handles state import and broadcasts the new state ---
    // In server.js
	socket.on('importState', async (newState) => {
		if (roleFromSocket(socket) === 'dm') {
			try {
				 // Basic validation of the imported state structure
				if (!newState || !Array.isArray(newState.tokens) || !Array.isArray(newState.walls) || !newState.gridSize) {
					 throw new Error('Invalid imported state structure');
				}

				// Apply the imported state to the server's gameState - assign raw parts first
				// Ensure default values/types for top-level state properties
				gameState.gridSize = newState.gridSize || { width: 40, height: 30 }; // Ensure gridSize is set early for wall normalization
				gameState.backgroundImageUrl = newState.backgroundImageUrl || '';
				gameState.isGridVisible = newState.isGridVisible !== undefined ? Boolean(newState.isGridVisible) : true;
				gameState.isMapFullyVisible = newState.isMapFullyVisible !== undefined ? Boolean(newState.isMapFullyVisible) : false;
				gameState.viewState = newState.viewState || { scale: 1, panX: 0, panY: 0 }; // Ensure viewState
				// Restore the initiative tracker when the import carries one;
				// imports from older saves without one keep the current tracker.
				if (newState.initiativeTracker && typeof newState.initiativeTracker === 'object') {
					gameState.initiativeTracker = normalizeInitiativeTracker(newState.initiativeTracker);
				}


				// Normalize imported walls based on the imported/default grid size
				gameState.walls = normalizeWalls(newState.walls, gameState.gridSize.width, gameState.gridSize.height);

				// --- ADDED: Normalize and ensure imported tokens have all properties on the SERVER ---
				// This prevents crashes if the imported JSON is missing expected token properties
				gameState.tokens = (newState.tokens || []).map(token => {
					let finalImageUrl = token.imageUrl || null;

					// If the imageUrl is a relative path from a zip (e.g., "images/orc.png"),
					// we need to convert it to a full data URL *if* the data was loaded from the zip.
					// However, the client-side code now handles loading from the ZIP and converting to data:url
					// before emitting. The server just needs to trust what it receives.
					// The main job here is to ensure all other properties are valid.

					return {
						...token, // Keep existing properties
						imageUrl: finalImageUrl, // Use the (potentially null) URL
						// Ensure all other properties have safe defaults
						x: Number.isFinite(token.x) ? Number(token.x) : 0,
						y: Number.isFinite(token.y) ? Number(token.y) : 0,
						size: Number.isFinite(token.size) && token.size > 0 ? Number(token.size) : 1,
						rotation: Number.isFinite(token.rotation) ? Number(token.rotation) : 0,
						maxHP: token.maxHP !== undefined ? Number(token.maxHP) : 0,
						hp: token.hp !== undefined ? Number(token.hp) : 0,
						initiative: token.initiative !== undefined ? Number(token.initiative) : 0,
						ac: token.ac !== undefined ? Number(token.ac) : 0,
						sightRadius: Number.isFinite(token.sightRadius) ? Number(token.sightRadius) : 0,
						isLightSource: Boolean(token.isLightSource),
						brightRange: Number.isFinite(token.brightRange) ? Number(token.brightRange) : 0,
						dimRange: Number.isFinite(token.dimRange) ? Number(token.dimRange) : 0,
						isMinion: Boolean(token.isMinion),
						owner: token.owner || null,
						parentOwner: token.parentOwner || null,
						backgroundColor: token.backgroundColor || null,
						id: token.id || `${Date.now()}_${Math.random().toString(36).substr(2, 9)}_${token.name || 'token'}`
					};
				});
				// --- END ADDED ---


				// Save the imported state immediately to the file
				// gameState now contains the normalized tokens array
				await fs.writeFile(stateFilePath, JSON.stringify(gameState, null, 2));

				// Broadcast the *entire* new state to all clients
				// This will trigger the 'fullStateUpdate' handler on clients, which also normalizes client-side
				io.emit('fullStateUpdate', gameState);

				// Send success notification back to the importing DM
				socket.emit('saveSuccess', 'Game state imported and saved successfully.');
				console.log(`Game state imported by DM "${getUsernameFromSocket(socket)}"`);

			} catch (err) {
				console.error('Error importing state:', err);
				socket.emit('error', `Failed to import game state: ${err.message}`);
			}
		} else {
			 socket.emit('error', 'Only the DM can import the state.');
		}
	});
	
	socket.on('toggleMapVisibility', (newState) => {
        // Only allow the DM to change this state
        if (roleFromSocket(socket) === 'dm') {
             const isNowVisible = Boolean(newState); // Ensure the received state is boolean
             // Only update the state if it's actually changing to avoid unnecessary broadcasts/saves
             if (gameState.isMapFullyVisible !== isNowVisible) {
                 gameState.isMapFullyVisible = isNowVisible;
                 console.log(`Map visibility toggle set to ${gameState.isMapFullyVisible} by DM "${getUsernameFromSocket(socket)}"`);
                 // Broadcast the new state to ALL clients (DMs and Players)
                 io.emit('mapVisibilityToggled', gameState.isMapFullyVisible);
                 saveStateDebounced(); // Auto-save state after change
             }
        } else {
            // Optionally send an error back if a non-DM tries to toggle
            socket.emit('error', 'Only the DM can toggle global map visibility.');
            console.warn(`Client ${socket.id} attempted unauthorized map visibility toggle.`);
        }
    });
	
	// --- NEW: Handler for updating token properties (stats, name, image, etc.) ---
	socket.on('updateTokenStats', ({ tokenId, hp, initiative, ac, maxHP, rotation, sightRadius, isLightSource, brightRange, dimRange, name, imageUrl }) => {
		const role = roleFromSocket(socket);
		const username = getUsernameFromSocket(socket);
		const token = gameState.tokens.find(t => t.id === tokenId);

		if (token && (role === 'dm' || token.owner === username || (token.isMinion && token.parentOwner === username))) {
			let changed = false;

			// --- DM-ONLY PROPERTIES ---
			if (role === 'dm') {
				if (maxHP !== undefined) { const numMaxHp = Number(maxHP); if (Number.isFinite(numMaxHp) && numMaxHp >= 0 && token.maxHP !== numMaxHp) { token.maxHP = numMaxHp; changed = true; } }
				if (sightRadius !== undefined) { const numSight = Number(sightRadius); if (Number.isFinite(numSight) && numSight >= 0 && token.sightRadius !== numSight) { token.sightRadius = numSight; changed = true; } }
				if (isLightSource !== undefined) { const boolLight = Boolean(isLightSource); if (token.isLightSource !== boolLight) { token.isLightSource = boolLight; changed = true; } }
				if (brightRange !== undefined) { const numBright = Number(brightRange); if (Number.isFinite(numBright) && numBright >= 0 && token.brightRange !== numBright) { token.brightRange = numBright; changed = true; } }
				if (dimRange !== undefined) { const numDim = Number(dimRange); if (Number.isFinite(numDim) && numDim >= 0 && token.dimRange !== numDim) { token.dimRange = numDim; changed = true; } }
				
				// Ensure dim is always >= bright
				if (token.dimRange < token.brightRange) {
					token.dimRange = token.brightRange;
					changed = true;
				}

				// --- ADDED: Handle name and imageUrl updates (DM-only) ---
				if (name !== undefined && typeof name === 'string' && token.name !== name.trim()) {
					token.name = name.trim();
					changed = true;
					console.log(`DM "${username}" renamed token ${tokenId} to "${token.name}"`);
				}
				if (imageUrl !== undefined && typeof imageUrl === 'string' && token.imageUrl !== imageUrl.trim()) {
					token.imageUrl = imageUrl.trim();
					changed = true;
					console.log(`DM "${username}" changed image for token ${tokenId}`);
				}
				// --- END ADDED ---
			}

			// --- Properties updatable by DM or Owner ---
			if (hp !== undefined) { const numHp = Number(hp); if (Number.isFinite(numHp) && token.hp !== numHp) { token.hp = numHp; changed = true; } }
			if (initiative !== undefined) { const numInit = Number(initiative); if (Number.isFinite(numInit) && token.initiative !== numInit) { token.initiative = numInit; changed = true; } }
			if (ac !== undefined) { const numAc = Number(ac); if (Number.isFinite(numAc) && token.ac !== numAc) { token.ac = numAc; changed = true; } }
			if (rotation !== undefined) {
				const numRotation = Number(rotation) % 360;
				if (Number.isFinite(numRotation) && token.rotation !== numRotation) { token.rotation = numRotation; changed = true; }
			}

			if (changed) {
				console.log(`Token properties updated: "${token.name}" (ID: ${tokenId}) by "${username}" (${role})`);
				io.emit('updateTokens', gameState.tokens);
				// Auto-save any changes
				saveStateDebounced();
			}
		} else {
			socket.emit('error', 'You do not have permission to edit this token.');
			console.warn(`Unauthorized attempt to edit token ${tokenId} by user ${username}`);
		}
	});
	
	// +++++++++++++ NEW DICE ROLLING HANDLER +++++++++++++
    socket.on('rollDice', (data) => {
		const username = getUsernameFromSocket(socket);
		const userRole = roleFromSocket(socket); // Get the user's role
		const diceString = data.diceString ? data.diceString.trim() : '';
		const isRollIntendedToBeHidden = data.isHidden && userRole === 'dm'; // Check if DM *intends* to hide

		if (!diceString) {
			socket.emit('error', 'Dice string cannot be empty.');
			return;
		}

		console.log(`${username} is rolling: ${diceString}` + (isRollIntendedToBeHidden ? " (intended hidden)" : ""));
		const timestamp = new Date().toISOString(); // Define timestamp once

		try { // <--- TRY BLOCK STARTS HERE
			const roll = new DiceRoll(diceString);

			// This is the complete result, always calculated
			const completeRollData = {
				roller: username,
				input: diceString,
				output: roll.output,
				total: roll.total,
				timestamp: timestamp
			};

			if (isRollIntendedToBeHidden) {
				// Send full result only to the DM who rolled
				// Add a flag so the DM's client knows this was *their* hidden roll
				socket.emit('diceResult', { ...completeRollData, isHiddenByDM: true, forPlayerView: false });

				// Send a generic message to other clients
				const hiddenMessageToPlayers = {
					roller: username,
					input: diceString, // Optional: show players what kind of dice
					output: "DM rolled privately: ???",
					total: "???",
					isHiddenByDM: true, // This flags it as a hidden roll outcome for players
					forPlayerView: true, // This helps client differentiate
					timestamp: timestamp
				};
				// Send to everyone EXCEPT the sender (DM)
				socket.broadcast.emit('diceResult', hiddenMessageToPlayers);
			
			} else {
				// Public roll, send full result to everyone
				// (including the roller, who might be a player or a DM rolling publicly)
				io.emit('diceResult', { ...completeRollData, isHiddenByDM: false, forPlayerView: false });
			}

		} catch (error) { // <--- CATCH BLOCK MATCHES THE TRY
			console.error(`Error rolling dice "${diceString}" for ${username}:`, error.message);
			socket.emit('error', `Invalid dice notation: ${error.message}`);
		}
	});
	
	socket.on('applyDamage', ({ diceString, targetId }) => {
		const username = getUsernameFromSocket(socket);
		const userRole = roleFromSocket(socket);

		if (userRole !== 'dm') {
			socket.emit('error', 'Only the DM can apply damage.');
			return;
		}

		const token = gameState.tokens.find(t => t.id === targetId);
		if (!token) {
			socket.emit('error', `Token with ID ${targetId} not found.`);
			return;
		}

		try {
			const roll = new DiceRoll(diceString);
			const damageDealt = roll.total;
			const oldHP = token.hp;

			token.hp = Math.max(0, token.hp - damageDealt);

			console.log(`${username} dealt ${damageDealt} damage to "${token.name}". HP: ${oldHP} -> ${token.hp}`);

			io.emit('updateTokens', gameState.tokens);

			// --- NEW: Use the structured damage notification system ---
			const damageInfo = {
				dealer: username,
				targetName: token.name,
				damage: damageDealt,
				newHP: token.hp,
				maxHP: token.maxHP,
				rollNotation: `(${roll.output})`, // Include dice roll details
				timestamp: new Date().toISOString()
			};

			// Send full details ONLY to the DMs
			connectedDMs.forEach(dmSocketId => {
				io.to(dmSocketId).emit('damageApplied', { ...damageInfo, forDM: true });
			});

			// Send limited details to all players
			const playerSockets = new Map([...connectedPlayers].filter(([id]) => !connectedDMs.has(id)));
			playerSockets.forEach((_, playerSocketId) => {
				io.to(playerSocketId).emit('damageApplied', { ...damageInfo, forDM: false });
			});

			saveStateDebounced();

		} catch (error) {
			console.error(`Error applying damage "${diceString}" for ${username}:`, error.message);
			socket.emit('error', `Invalid dice notation: ${error.message}`);
		}
	});
	
	socket.on('applySpecificDamage', ({ damage, targetId, dealerUsername }) => {
		const userRole = roleFromSocket(socket);

		if (userRole !== 'dm') {
			socket.emit('error', 'Only the DM can apply damage.');
			return;
		}

		const token = gameState.tokens.find(t => t.id === targetId);
		if (!token) {
			socket.emit('error', `Token with ID ${targetId} not found.`);
			return;
		}

		const damageValue = Number(damage);
		if (!Number.isFinite(damageValue)) {
			socket.emit('error', 'Invalid damage amount provided.');
			return;
		}

		const oldHP = token.hp;
		token.hp = Math.max(0, token.hp - damageValue);

		console.log(`DM applied ${damageValue} damage to "${token.name}" (from ${dealerUsername}'s roll). HP: ${oldHP} -> ${token.hp}`);

		// Broadcast updated tokens so HP tint updates
		io.emit('updateTokens', gameState.tokens);

		// --- Use the structured damage notification system ---
		const damageInfo = {
			dealer: dealerUsername, // The player who originally rolled
			targetName: token.name,
			damage: damageValue,
			newHP: token.hp,
			maxHP: token.maxHP,
			timestamp: new Date().toISOString()
		};
		
		// Send full details ONLY to the DMs
		connectedDMs.forEach(dmSocketId => {
			io.to(dmSocketId).emit('damageApplied', { ...damageInfo, forDM: true });
		});

		// Send limited details to all players
		const playerSockets = new Map([...connectedPlayers].filter(([id]) => !connectedDMs.has(id)));
		playerSockets.forEach((_, playerSocketId) => {
			io.to(playerSocketId).emit('damageApplied', { ...damageInfo, forDM: false });
		});
		
		saveStateDebounced();
	});
	
	socket.on('startInitiative', () => {
		if (roleFromSocket(socket) === 'dm') {
			const combatants = gameState.tokens
			.filter(token => token.initiative > 0)
			.map(token => ({
				tokenId: token.id,
				initiative: token.initiative || 0,
			}));

			// Sort by initiative, highest first
			combatants.sort((a, b) => b.initiative - a.initiative);

			gameState.initiativeTracker = {
				tokenOrder: combatants,
				currentIndex: combatants.length > 0 ? 0 : -1,
				roundCount: combatants.length > 0 ? 1 : 0,
			};

			console.log(`Initiative started by DM "${getUsernameFromSocket(socket)}"`);
			io.emit('updateInitiativeTracker', gameState.initiativeTracker);
			saveStateDebounced();
		} else {
			socket.emit('error', 'Only the DM can start initiative.');
		}
	});

	socket.on('nextTurn', () => {
		if (roleFromSocket(socket) === 'dm') {
			const tracker = gameState.initiativeTracker;
			if (tracker.tokenOrder.length > 0) {
				tracker.currentIndex++;
				// If we've gone past the last person, loop back to the start and increase the round count.
				if (tracker.currentIndex >= tracker.tokenOrder.length) {
					tracker.currentIndex = 0;
					tracker.roundCount++;
				}
				io.emit('updateInitiativeTracker', tracker);
				saveStateDebounced();
			}
		} else {
			socket.emit('error', 'Only the DM can advance the turn.');
		}
	});

	socket.on('endInitiative', () => {
		if (roleFromSocket(socket) === 'dm') {
			// Reset the tracker state to its default "off" state.
			gameState.initiativeTracker = {
				tokenOrder: [],
				currentIndex: -1,
				roundCount: 0,
			};
			console.log(`Initiative ended by DM "${getUsernameFromSocket(socket)}"`);
			io.emit('updateInitiativeTracker', gameState.initiativeTracker);
			saveStateDebounced();
		} else {
			socket.emit('error', 'Only the DM can end initiative.');
		}
	});
	
	socket.on('clearBoard', () => {
        if (roleFromSocket(socket) === 'dm') {
            console.log(`Board clear requested by DM: ${getUsernameFromSocket(socket)}`);

            gameState.tokens = [];
            io.emit('updateTokens', gameState.tokens);

            gameState.walls = normalizeWalls([], gameState.gridSize.width, gameState.gridSize.height);
            io.emit('updateWalls', gameState.walls);

            gameState.backgroundImageUrl = '';
            io.emit('updateBackground', gameState.backgroundImageUrl);

            gameState.isGridVisible = true;
            io.emit('updateGridVisibility', gameState.isGridVisible);
            
            gameState.isMapFullyVisible = false;
            io.emit('mapVisibilityToggled', gameState.isMapFullyVisible);

            saveStateDebounced(); 
            socket.emit('saveSuccess', 'Board cleared successfully.');
        } else {
            socket.emit('error', 'Only the DM can clear the board.');
        }
    });


    socket.on('disconnect', (reason) => {
        console.log('Client disconnected:', socket.id, 'Reason:', reason);

        // Remove from connected sets/maps
        connectedDMs.delete(socket.id);
        // Remove the socket ID and username from the map of active players
        connectedPlayers.delete(socket.id);
        console.log(`Removed socket ${socket.id} from active players. Reason: ${reason}`);


        // Broadcast updated list of connected client usernames
        io.emit('clients', Array.from(connectedPlayers.values()));
    });

    // Optional: Add a ping/pong handler if needed for monitoring latency
    // socket.on('ping', (callback) => { callback(); });
});

// Export for Electron (and potentially other uses)
module.exports = { server, io, loadState, saveStateImmediate };