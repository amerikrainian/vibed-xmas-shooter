# Decisions

## 1. Simulation

1. The world is plain data and `stepWorld(world, inputs, rewind)` is the only thing that changes it. `src/sim` type-checks without the DOM library (`tsconfig.sim.json`), and ESLint forbids it from importing anything outside itself or using clocks and `Math.random`.
2. Movement and trigger logic live in `stepPlayer`, which both the host and the client's prediction call. That is what keeps prediction exact.
3. The hand-made arena, like every level, is made of axis-aligned boxes only, including the stairs (step-up of 0.45 m). It is symmetric under a half turn about the centre. A one-metre cell index keeps collision queries cheap.
4. Players do not collide with each other. In a peer-to-peer game that would make prediction of the local player depend on the other player's uncertain position.
5. A self-kill scores for the other side. With several other sides there is no fair receiver, so it costs a point instead.
6. No headshots. The characters have oversized heads, and touch players would be at a disadvantage.
7. `PlayerInput.weapon` is the wanted weapon rather than a "next" command, so a lost packet cannot skip a switch.
8. Determinism holds for one JavaScript engine. `Math.sin` may differ in the last bit between engines, which does not matter because only the host's result counts and the client corrects to it.
9. Bots navigate a grid derived from the arena geometry using the same walking rules as the players, so changing the arena needs no waypoint work.
10. Scores belong to teams, and without teams every slot is a team of its own. The rules therefore have no separate cases for the two modes.
11. Slots never move. Switching teams swaps the team numbers of two slots, so clients, bots and connections keep their slot for the whole session. It costs a respawn, so it cannot be used to escape.
12. Bots look at their target every tick and at everyone else six times a second. Eight bots and the simulation take about 0.15 ms per tick on a desktop, in the largest building.
13. Levels are generated from two small numbers, the map and the match size, which travel in every snapshot. Host and clients build the same level themselves, so no geometry is sent. The generator therefore only uses arithmetic that every browser rounds alike.
14. The generator splits a rectangle into rooms and hallways, joins them with a random spanning tree of doorways so that everything can be reached, and adds more doorways and windows so that there are ways round. Furniture may not block a doorway, a platform's steps, or cut a room in two.
15. three-pathfinding was considered and not used. It searches a navigation mesh that has to be made beforehand, which generated levels do not have. The game's own grid is built from the same collision code that players move with, so it suits any level.
16. Bots look for one enemy at a time and choose a person over a bot 70% of the time. They learn roughly where that enemy is every four seconds, so they converge without following a player through walls.

## 2. Assets

1. The first choice was Quaternius's Toon Shooter Game Kit. Its official download is a Google Drive folder, which answered "Quota exceeded" for every file, so everything comes from Kenney instead: one creator for characters, weapons, level pieces and sounds.
2. The eight characters were chosen to differ in outline (hard hat, antennae, plume, cap, buns) as well as in colour. Teams are marked by rings and name tags, not by outfit, so every player stays recognisable.

## 3. Networking

1. PeerJS's "unreliable" mode only sets `ordered: false`. It never sets `maxRetransmits`, so lost messages are still resent. State therefore goes over a second, pre-negotiated channel (`ordered: false, maxRetransmits: 0`) opened on the `RTCPeerConnection` that PeerJS creates. Events use PeerJS's own channel in reliable mode.
2. Messages are JSON text. A snapshot is about 400 bytes, so a binary format would add risk for little gain. Every field from the peer is range-checked, and lengths and rates are capped.
3. The client runs at the host's rate. The host consumes exactly one input per tick, so a client cannot move faster by sending more. Each packet repeats the last five inputs, which covers normal loss.
4. The client reports which host tick it was drawing. The host rewinds the target by that much for hitscan, never by more than 300 ms and never across a respawn.
5. Rockets are not lag compensated, since they are slow and can be dodged.
6. The client's own shots are shown at once, but only the host decides hits.
7. If the connection itself dies while a page is in the background, the client dials the host again and proves who it is with a token from the first handshake.
8. When a human leaves a room that has "fill with bots" on, a bot takes the slot. In a duel a new match starts; a larger one carries on.
9. A duel waits for an absent player, but a larger match does not, because one closed phone should not stop seven people. For the same reason the host alone decides on a rematch there.
10. The host talks to every guest directly and guests never talk to each other. That keeps one authority and needs seven connections rather than twenty-eight.
11. Room codes have 6 digits so that they can be said aloud and typed on a number pad. A stranger could guess one, but rooms are short-lived and all they gain is a place in a match. If a code is in use, the host draws another.
12. Friends meet in a room whose 24-character code both devices keep after their first duel. Each one first tries to open that room and joins it if it is taken, so nobody has to decide who hosts, and choosing at the same moment works too. The broker gives a device its own room back by a secret token, so a connection that has not timed out yet does not lock it out.
13. A device never tells which codes it already has for someone. Unless they meet in their own room, a new code replaces the old one, so pretending to be somebody else's device does not reveal where friends meet.

## 4. Interface and input

1. Mouse aiming works without pointer lock, because the lock can be refused or lost. Arrow keys and F or Enter allow play without a mouse at all.
2. The touch layer covers the screen and hit-tests buttons itself, so one finger can start on the fire button and keep aiming anywhere.
3. The rotate prompt appears only during play. Menus work in portrait.
4. Menus are ordinary HTML with headings, labels, focus handling and spoken announcements (`aria-live`) for your own kills and deaths, connection changes and results. Other players' kills appear only in the feed, since with eight players they would drown out everything else. Teammates' footsteps are quieter than enemies'. Opponent footsteps, shots and reloads are placed in 3D sound.
5. Automatic quality only steps down, never back up, so it cannot flicker between two presets.
6. The move stick rests visibly above the bottom edge and is never drawn lower than that. Pushing up from the bottom edge is the iPhone's home gesture, which a web page cannot block, so the layout steers thumbs away from it. A touch can still start anywhere on the left.
7. There is no QR code. The iPhone's camera opens links in Safari rather than in the Home Screen game, which brings the toolbars back, and scanning inside the game would need camera access and a decoder.
8. Codes are shown with spaces between the digits so that screen readers say them one by one. Fields accept them with or without.

## 5. Testing

1. Browser tests use a private PeerServer and never contact the public broker.
2. For complete matches, the debug hook suggests moves and the test turns them into DOM input events in the page. Separate tests use the browser's own keyboard, mouse and three-finger touch input.
3. Bot matches in browser tests run at twice normal speed. Online matches always run at normal speed.
4. Playwright's WebKit draws in software and manages about 20 fps at an iPhone's 3x pixel density, against 1.4 ms per frame spent in the game's own code. The complete WebKit match therefore runs in the iPhone viewport at 1x; the layout tests run at 3x.
5. Playwright's WebKit is not used for the online tests, which use Chromium for both the phone and the desktop page.
