# Snowdown Arena

A first-person arena shooter for one to eight players that runs in the browser on desktop and phones. Play against bots, or send friends a link and play directly, browser to browser, everyone for themselves or in two teams.

It is a static site: there is no game server.

## 1. Controls

### 1.1 Mouse and keyboard

- Move: W, A, S, D
- Look: mouse, or the arrow keys
- Fire: left mouse button, F or Enter
- Jump: Space
- Reload: R
- Weapons: 1, 2, 3, Q or the mouse wheel
- Menu: Escape

### 1.2 Touch (landscape)

- Move: drag anywhere on the left side
- Look: drag on the right side
- Fire: hold the fire button; drag from it to aim while firing
- Jump, reload, switch weapon and menu: their own buttons on the right

The game shows the controls for whichever input was used last. Aim assist applies to touch only and can be changed or turned off in the settings.

### 1.3 Weapons and pickups

- Rifle: accurate at any range
- Shotgun: eight pellets, devastating up close
- Launcher: slow shots with splash damage, which can hurt you too
- Gingerbread on a red ring restores 40 health. A crate on a blue ring gives ammunition for every weapon.
- Blowing yourself up gives the other side a point, or costs you one when there are several other sides.

### 1.4 Match sizes and teams

| Players | Points to win alone | Points to win in teams |
| --- | --- | --- |
| 1 | Practice, no opponents | - |
| 2 | 10 | - |
| 3 to 4 | 15 | 20 |
| 5 to 6 | 20 | 30 |
| 7 to 8 | 20 | 40 |

Every match takes place on a new level. More than two players get a generated building of rooms, hallways and open yards, joined by narrow and wide doorways and windows to shoot through. It grows with the number of players. Two players get either a small building or the original arena.

Each of the eight places has its own character, and players without a name go by it. In team matches, teammates have a name above them and a blue ring, and enemies a red ring. Teammates cannot hurt each other. "Switch team" in the menu trades places with a bot or an empty place on the other side. Your name is in the settings.

## 2. Playing online

1. Choose the number of players and teams, then "Create online room", and tell the others the code or send the link. Tick "Fill empty places with bots" to play while you wait.
2. The others open the link and choose "Join match", or enter the 6-digit room code, which joins after the last digit. "Paste and join" takes a code or link from the clipboard. Without bots, a room for more than two waits in a lobby until it is full or the host starts the match. Later players join the running match.
3. With two players, the match pauses for up to 15 seconds if either leaves the page, and then ends. With more, it goes on: a bot covers for the missing player if bots are on, and after 15 seconds their place is free again. If the host is away, everyone waits.

The menu pauses bot matches, but not online ones.

### 2.1 Playing with the same person again

After a two-player online match, both devices remember each other. From then on the main menu has a "Play with" button for the latest opponent, and "Friends" lists up to eight. When both players choose each other, in any order, the match starts. No code is needed. This is stored only in the browser, so clearing its data or moving to another device forgets it; playing once with a code brings it back.

### 2.2 Full screen on iPhone

Safari on iPhone does not let a page hide its toolbars, so a thumb that looks around can touch them. To get rid of them, open the Share menu (in some versions inside the More menu), choose "Add to Home Screen", leave "Open as Web App" on, and start the game from the new icon. "Full screen" in the main menu explains the same.

Invitation links still open in the browser. In the Home Screen game, enter the code, use "Paste and join", or choose a friend. Settings and friends are stored separately from the browser's.

## 3. Development

Requires Node.js 24 or newer.

| Command | What it does |
| --- | --- |
| `npm install` | Installs dependencies |
| `npm run dev` | Development server |
| `npm run check` | Type check, lint, unit tests and production build |
| `npm run e2e` | Builds, then runs the browser tests (first run `npx playwright install chromium webkit`) |
| `npm run shots` | Builds, then saves screenshots to `screenshots/` and checks for overlapping or clipped controls |

### 3.1 Inspecting the running game over HTTP

With `npm run dev` running and the game open in a browser tab, the development server answers on `/dev`. Requests from other machines and other websites are refused, and none of this exists in the production build.

| Request | Answer |
| --- | --- |
| `GET /dev/state` | Current screen, the match as shown to the player, connection status, draw calls |
| `GET /dev/log` | Recent screen reader announcements and page errors |
| `POST /dev/eval` | Result of a JavaScript expression; `arena` is the debug hook |
| `POST /dev/key` | Presses a key, for example `KeyW:500` to hold W for half a second |

Example: `curl -d "KeyW:500" http://localhost:5173/dev/key`

Adding `?debug` to the address of a production build loads the same hook as `window.__arena`, which the browser tests use. With it, `&map=7` plays on that level every time; 0 is the original arena and 1 to 999 are generated.

### 3.2 Assets

`node tools/node/build-assets.mjs` copies the chosen files from unpacked Kenney packs in `assets-src/` (not in the repository) to `public/assets/`, converts the sounds, and writes `CREDITS.md`. `node tools/node/build-icons.mjs` draws the Home Screen icons. See `DECISIONS.md` for where the packs come from.

## 4. Architecture

| Folder | Responsibility |
| --- | --- |
| `src/sim` | The whole game as a deterministic 60 Hz simulation: arena, level generator, movement, weapons, match rules, navigation, bots. No browser, three.js or network code; runs in Node |
| `src/net` | Host and client sessions, message validation, and the `Transport` interface with PeerJS and in-memory versions |
| `src/input` | Mouse, keyboard and touch, turned into one `PlayerInput`; touch aim assist |
| `src/render` | three.js scene, characters, effects, quality presets |
| `src/audio` | Web Audio with 3D placement |
| `src/ui` | Menus and heads-up display in plain HTML |
| `src/game` | The frame loop that ties a session to input, picture and sound |

Humans, remote players and bots all drive the simulation through `PlayerInput`, and nothing else.

Online, the host's browser runs the simulation:

1. The client sends its inputs 60 times a second, each packet repeating the last five.
2. The client also applies them at once to its own copy of the player. When a snapshot arrives (30 per second) it starts again from the host's result, replays what the host has not seen yet, and fades out any difference.
3. The other players are drawn 100 ms in the past, blended between snapshots. With more than one guest there are 20 snapshots a second, and each guest gets full details only of their own player. A host with seven guests uploads about 0.75 Mbit/s.
4. For hitscan shots the host moves the targets back to where the client saw it, by at most 300 ms.
5. State travels on an unordered channel without retransmission. Events such as hits and kills travel on a reliable one.

`DECISIONS.md` explains the reasons behind these choices.

## 5. Configuration

`public/config.json` is read at start-up, so a deployed site can be changed without touching code:

- `peerServer`: PeerJS broker options (`host`, `port`, `path`, `key`, `secure`). Empty means the public PeerJS broker.
- `iceServers`: STUN and TURN servers in WebRTC's format. To add TURN, append for example
  `{ "urls": "turn:turn.example.com:3478", "username": "name", "credential": "password" }`.
  Anything in this file is public, so use short-lived or restricted TURN credentials.

## 6. Deployment

`.github/workflows/deploy.yml` checks, builds and deploys every push to `main`. It asks GitHub Pages for the site's base path and passes it to Vite as `BASE_PATH`. Pages must be set to deploy from GitHub Actions.

## 7. Known limits

1. **No TURN server.** Players connect directly. This fails on some networks, typically strict office, school or mobile ones, and the game then says so. A TURN server can be added as described in section 5.
2. **Matchmaking uses the public PeerJS broker**, which has no guaranteed uptime. Bot matches do not need it.
3. **The host is trusted.** The host's browser decides everything, so a host who modifies the game can cheat, and hosting has no network delay. Clients can only send inputs, which are checked.
4. Direct connections reveal IP addresses between the host and each guest, as with any peer-to-peer game.
5. If the host closes the page, the match is over. There is no host migration.
6. Testing on phones was done with emulated devices (WebKit and Chromium), not real ones.

7. On some iOS versions a Home Screen game started sideways leaves a blank strip on the screen (WebKit bug 336512). Turning the phone upright and back removes it until the next start.

## 8. Credits

Art and sound by [Kenney](https://kenney.nl), CC0. See `CREDITS.md` for every file.
