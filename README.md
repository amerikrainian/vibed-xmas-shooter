# Snowdown Arena

A 1v1 first-person arena shooter that runs in the browser on desktop and phones. Play against a bot, or send a friend a link and play directly, browser to browser. First to 10 kills wins.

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
- Blowing yourself up gives your opponent a point.

## 2. Playing online

1. Choose "Create online room" and send the link. Tick "Fill the empty slot with a bot" to play while you wait.
2. The other player opens the link and chooses "Join match".
3. If either player leaves the page, the match pauses for up to 15 seconds and then ends.

The menu pauses bot matches, but not online ones.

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

Adding `?debug` to the address of a production build loads the same hook as `window.__arena`, which the browser tests use.

### 3.2 Assets

`node tools/node/build-assets.mjs` copies the chosen files from unpacked Kenney packs in `assets-src/` (not in the repository) to `public/assets/`, converts the sounds, and writes `CREDITS.md`. See `DECISIONS.md` for where the packs come from.

## 4. Architecture

| Folder | Responsibility |
| --- | --- |
| `src/sim` | The whole game as a deterministic 60 Hz simulation: arena, movement, weapons, match rules, navigation, bots. No browser, three.js or network code; runs in Node |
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
3. The opponent is drawn 100 ms in the past, blended between snapshots.
4. For hitscan shots the host moves the target back to where the client saw it, by at most 300 ms.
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
4. Direct connections reveal each player's IP address to the other, as with any peer-to-peer game.
5. If the host closes the page, the match is over. There is no host migration.
6. Testing on phones was done with emulated devices (WebKit and Chromium), not real ones.

## 8. Credits

Art and sound by [Kenney](https://kenney.nl), CC0. See `CREDITS.md` for every file.
