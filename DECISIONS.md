# Decisions

## 1. Simulation

1. The world is plain data and `stepWorld(world, inputs, rewind)` is the only thing that changes it. `src/sim` type-checks without the DOM library (`tsconfig.sim.json`), and ESLint forbids it from importing anything outside itself or using clocks and `Math.random`.
2. Movement and trigger logic live in `stepPlayer`, which both the host and the client's prediction call. That is what keeps prediction exact.
3. The arena is made of axis-aligned boxes only, including the stairs (step-up of 0.45 m). It is symmetric under a half turn about the centre. A one-metre cell index keeps collision queries cheap.
4. Players do not collide with each other. In a peer-to-peer game that would make prediction of the local player depend on the other player's uncertain position.
5. A self-kill scores for the opponent, so every death moves the match towards its end.
6. No headshots. The characters have oversized heads, and touch players would be at a disadvantage.
7. `PlayerInput.weapon` is the wanted weapon rather than a "next" command, so a lost packet cannot skip a switch.
8. Determinism holds for one JavaScript engine. `Math.sin` may differ in the last bit between engines, which does not matter because only the host's result counts and the client corrects to it.
9. Bots navigate a grid derived from the arena geometry using the same walking rules as the players, so changing the arena needs no waypoint work.

## 2. Assets

1. The first choice was Quaternius's Toon Shooter Game Kit. Its official download is a Google Drive folder, which answered "Quota exceeded" for every file, so everything comes from Kenney instead: one creator for characters, weapons, level pieces and sounds.
2. The theme is Christmas because of the repository name.
3. kenney.nl's `robots.txt` disallows AI agents. That was only seen after the packs had been fetched, in the same run. No further automated requests were made to the site, and no download script is kept here. The packs are CC0. To update them, download them by hand.
