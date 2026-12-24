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

## 3. Networking

1. PeerJS's "unreliable" mode only sets `ordered: false`. It never sets `maxRetransmits`, so lost messages are still resent. State therefore goes over a second, pre-negotiated channel (`ordered: false, maxRetransmits: 0`) opened on the `RTCPeerConnection` that PeerJS creates. Events use PeerJS's own channel in reliable mode.
2. Messages are JSON text. A snapshot is about 400 bytes, so a binary format would add risk for little gain. Every field from the peer is range-checked, and lengths and rates are capped.
3. The client runs at the host's rate. The host consumes exactly one input per tick, so a client cannot move faster by sending more. Each packet repeats the last five inputs, which covers normal loss.
4. The client reports which host tick it was drawing. The host rewinds the target by that much for hitscan, never by more than 300 ms and never across a respawn.
5. Rockets are not lag compensated, since they are slow and can be dodged.
6. The client's own shots are shown at once, but only the host decides hits.
7. If the connection itself dies while a page is in the background, the client dials the host again and proves who it is with a token from the first handshake.
8. When a human opponent leaves a room that has "fill with a bot" on, the bot takes the slot and a new match starts, with the room still open.
