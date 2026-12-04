# Thor-Grid VTT

**A simple, self-hosted, cross-platform virtual tabletop for local network TTRPG sessions.**

---

## Latest Release: Version 3.4.5 - Stacked Labels

This version fixes token name labels smushing together when tokens cluster — a DM label like "gobby 3 (HP: 8/8, Init: 16, AC: 14)" is about 250px wide, so three tokens on neighbouring cells had their labels piled on top of each other. Overlapping labels now stack upward above the cluster instead, so every label stays readable; the selected token's label stays closest to its token, and Hide Labels still hides them all if the stack gets too tall. The Center on Me button is also renamed to "Center Me" so it fits on one line in the control panel.

**> > > [Download v3.4.5 Here](https://github.com/Thor-Grid/ThorGridVTT/releases/latest) < < <**

The full, detailed user guide is included with the application and available as a PDF in the release downloads.

---

## Version History

### **v3.4.5 - Stacked Labels**
*   **Stacked Token Labels:** When tokens cluster together, their name labels now stack upward above the cluster instead of smushing on top of each other. Every label stays visible, measured at its real size (including the taller two-line light-source labels), with the selected / hovered token's label kept closest to its token. The old behaviour hid overlapping labels when zoomed out, which lost labels exactly when tokens were bunched up. If a big stack gets too tall, Hide Labels still hides them all.
*   **"Center Me" Button:** The Center on Me button is renamed to "Center Me" so its text fits on one line in the narrow control panel. It works exactly as before.

### **v3.4.4 - Stay With Your Token**
*   **Center on Me Button:** A new button next to Reset View centres the view on your token — for a player, your selected token, or your first owned token if nothing is selected. For the DM it only ever uses the token you have selected, so with nothing selected it does nothing instead of jumping to some random token out of the dozens on the map. It keeps your current zoom level, so it just brings your token back into the middle of the screen instead of resetting the whole view to 1x.
*   **Pinch Zoom Anchors to Your Token:** Pinch zooming on a phone now zooms around your token instead of the midpoint between your fingers, so your token stays where it was on screen while you zoom in or out instead of sliding off the edge. If you have no token on the map, pinch zoom works exactly as before, around your fingers.

### **v3.4.3 - Slide-Along-Walls Movement**
*   **Slide-Along-Walls Dragging:** Token drags now try the diagonal step first, then slide along the wall (X-only, then Y-only) when the diagonal step is blocked by a wall corner. A token dragged diagonally toward a 1-cell doorway slides into line and passes through it instead of sticking on the corner — the fix that was most needed on phones, where a finger almost never drags perfectly straight.
*   **Diagonal Movement Unchanged:** In open space, diagonal movement works exactly as before — one diagonal step at a time, same speed, same feel. The slide only kicks in when the diagonal step is blocked.
*   **Walls Still Block:** Every candidate step is still checked against walls, in bounds, one cell at a time, on the client and again on the server. No step can ever land on a wall cell, and a token boxed in by walls stays boxed in.

### **v3.4.2 - Stability & DM Tools Update**
*   **Looser Socket.IO Heartbeats:** Ping interval/timeout changed from 10s/5s to the Socket.IO defaults of 25s/20s, so a slow or flaky ad-hoc connection no longer times out and drops players.
*   **Unlimited Reconnection + Auto Re-Login:** The client no longer gives up after 5 reconnect attempts, and a dropped client now logs back in automatically with its saved username and role. Reconnect events are now listened for on the Socket.IO Manager, where they actually fire in Socket.IO 4.x.
*   **Lighter Token Drags:** Moving a token now broadcasts a small `updateToken` delta (token id, x, y, rotation) instead of the full tokens array — including base64 token images — on every step.
*   **Initiative Tracker Persists:** The tracker is now restored from the saved state on startup and from imported states, instead of resetting combat on every restart.
*   **Single DM:** Only the first person to log in as DM gets the DM slot. A second DM login is rejected with "A DM is already in this session" until the first DM disconnects, when the slot frees up.
*   **Batch Token Adding:** The DM token form now has a Quantity box (1–10). Adding several copies at once numbers them ("Zombie 1", "Zombie 2", "Zombie 3") and places each on the nearest free cell to the spawn point — never stacked, never on a wall, never on top of another token. If there is no free space nearby, only the copies that fit are added and the DM is told how many. Single-token adds use the same free-cell placement.
*   **Quick Room Generator:** A new DM panel generates a room centred on the current scene in one click — sizes 5x5, 10x10, 15x15 and 20x20, as an Empty Arena or a Tavern Common Room (bar counter along the north wall and 2x2 tables: none in a 5x5, 2 in a 10x10, 4 in larger rooms). Every room has a 1-cell door gap in the south wall. It only adds walls — it never clears the map, moves a token, or resizes the scene — and it never walls over a token: cells where a token stands are left open. A room that does not fit the current scene size is refused with a message instead of drawing half a room.
*   **Safe Dependency Bumps:** Electron 32.3.3, Socket.IO 4.8.4, Express 4.22.3, and the Electron Forge 7.11.2 makers — same majors, no breaking changes.

### **v3.4.1 - Build Fix**
*   Corrected a build failure caused by a file path containing a space.

### **v3.4.0 - The Combat & Content Update**
*   **Full Initiative Tracker:** Start combat, automatically sort tokens by initiative, and advance through turns. Any token with an initiative of 0 is ignored.
*   **Active Turn Highlighting:** The token whose turn it is gets a bright yellow highlight on the map.
*   **Show/Hide Labels Toggle:** Clean up a cluttered map by hiding all token labels except for the one you are hovering over or have selected.
*   **Expanded Monster Library:** The Python dungeon generator and the downloadable `monsters.zip` now include over 25 unique creature types.
*   **User Guide in App:** Access the full user guide via a button in the control panel, which works in both the desktop app and browsers.

### **v3.3.x - The Context Menu & Portability Revolution**

This series of updates focuses on major quality-of-life improvements for the DM, streamlining token management and enhancing session portability.

*   **v3.3.3 (Latest): Full Token Context Menu**
    *   **Right-click (or long-press) a token** to open a comprehensive editing menu directly on the map.
    *   DMs can instantly edit a token's **Name, Image URL, HP, AC, Initiative, Rotation, Sight, and Light Source properties**.
    *   A new **"Browse..." button** allows DMs using the desktop app to select local image files from their computer.
    *   **Full Image Portability:** Local images added via the "Browse..." button are now correctly packaged into the `.zip` save file, making sessions fully portable.
    *   DMs can now **click any dice roll result in the log** to apply that number as damage to the selected token.

*   **v3.3.2: The Living Dungeon Update**
    *   **Dungeon Generator Overhaul**: The core generation logic was rewritten for stability and to support a host of new features that bring dungeons to life.
    *   **Varied Corridor Styles**: Added support for standard, wide, and jagged/cavernous corridor styles.
    *   **Dynamic Room Features**: Rooms can now be generated with tactical elements like pillars and pools of water.
    *   **Secrets & Dangers**: The generator can now automatically place hidden traps and secret doors for the DM.
    *   **Enhanced User Control**: The generator prompts the user to set the probability for all new features, allowing for full customization.
    *   **Critical Bug Fixes**: Resolved major bugs including failed corridor generation and the "trail of doors" issue.

### **v3.1.x - The Dice Roller & DM Tools**

This major version introduced a complete dice rolling system, transforming ThorGridVTT into a more comprehensive VTT solution.

*   **v3.1.1: Sound for Dice Rolls**
    *   An audible sound now plays for all users when dice are rolled, providing a clear audio cue for actions.
*   **v3.1.0: DM Hidden Rolls**
    *   The Game Master can now make "hidden" dice rolls. A toggle in the dice roller hides the results from players while keeping them visible to the DM, perfect for secret checks and suspense.
*   **v3.0.0: The Dice Roller Revolution**
    *   Introduced a full-featured dice roller supporting complex formulas like `2d20kh1` (advantage), `2d20kl1` (disadvantage), and modifiers like `5d8+5`.

### **v2.x - Building the Modern VTT Experience**

This series of releases laid the foundation for modern VTT functionality, focusing on immersion, game management, and quality-of-life improvements.

*   **v2.2.0: Dynamic Vision & Walls**
    *   A game-changing update that added **Wall Collision**. Tokens are now stopped by drawn walls, increasing immersion.
    *   The vision system was enhanced, allowing players to only see walls they are adjacent to, building upon the Fog of War system.
*   **v2.1.2 - v2.1.9: Fog of War & Combat Stats**
    *   The initial **Fog of War** system was implemented, obscuring the map from the players' view based on token vision and light sources.
    *   Tokens were updated to display key **Combat Stats** like HP, making it easier to track combat status at a glance.
*   **Quality of Life & Platform Support (v2.1 - v2.2.8)**
    *   **Linux Support:** Official `.deb` installers were introduced for Debian/Ubuntu based systems.
    *   **UI/UX Toggles:** Added toggle buttons to easily show/hide the entire map or the gridlines for all players.
    *   **Compressed Game Saves:** The export/import function was upgraded to handle large save states using `.zip` compression.
    *   **Custom Scene Size:** Added the ability to define a custom scene size for your maps.
    *   Numerous bug fixes and stability improvements.

### **v1.x - The Foundation**

The initial versions of ThorGridVTT established the essential "map and token" tools for basic gameplay.

*   **v1.0.4 - v1.0.6: Initial Release**
    *   Established the core client/server architecture with distinct DM and Player roles.
    *   Implemented token creation with custom colors or images uploaded from local files.
