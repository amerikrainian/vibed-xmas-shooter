import { finishArena, type Arena, type PickupSpot, type Solid, type SpawnSpot } from './arena';
import { rand } from './math';

/**
 * Generates a building: rooms and hallways joined by doorways and windows, with some rooms open to the sky.
 *
 * Host and clients each build the level from the same two numbers, possibly in different browsers, so positions may only
 * come from operations that every engine rounds alike: + - * / and Math.sqrt, floor and imul. The yaw of a spawn is the
 * exception: only the host reads it, and it reaches clients in the spawn event.
 *
 * Everything sits on one-metre cells. Walls run through the middle of a line of cells, which keeps the centres of the
 * cells beside them clear for navigation.
 */
export const MAX_MAP = 999;
export const WALL_HEIGHT = 3.2;
const DOOR_HEIGHT = 2.4;
const SILL = 1.1;
const THICK = 0.2;
const MIN_ROOM = 5;

interface Room { i0: number; i1: number; k0: number; k1: number; kind: 'room' | 'hall' | 'yard' }
interface Opening { at: number; half: number; kind: 'door' | 'wide' | 'window' }
/** Along cells a to b (exclusive) at line `c`. `alongX` walls run in the x direction. */
interface Wall { alongX: boolean; c: number; a: number; b: number; openings: Opening[] }
interface Edge { r: number; s: number; wall: Wall; from: number; to: number }

export function generate(map: number, size: number): Arena {
  for (let attempt = 0; ; attempt++) {
    const a = attemptMap({ rng: Math.imul(map * 16 + size, 0x9e3779b1) + attempt }, size);
    if (a) return a;
  }
}

function attemptMap(r: { rng: number }, size: number): Arena | null {
  const int = (lo: number, hi: number): number => lo + Math.floor(rand(r) * (hi - lo + 1));
  const chance = (p: number): boolean => rand(r) < p;
  const shuffle = <T>(l: T[]): T[] => { for (let i = l.length - 1; i > 0; i--) { const j = int(0, i); [l[i], l[j]] = [l[j]!, l[i]!]; } return l; };

  // Room to breathe grows with the number of players.
  const area = 500 + 260 * Math.max(2, size);
  const hz = Math.floor(Math.sqrt(area / 1.45) / 2 + 0.5);
  const hx = Math.floor(area / hz / 4 + 0.5);
  const nx = hx * 2;
  const nz = hz * 2;

  // --- floor plan ---
  const rooms: Room[] = [];
  const walls: Wall[] = [];
  const split = (i0: number, i1: number, k0: number, k1: number, depth: number): void => {
    const w = i1 - i0;
    const d = k1 - k0;
    const acrossX = w > d * 1.25 ? true : d > w * 1.25 ? false : chance(0.5);
    const len = acrossX ? w : d;
    const other = acrossX ? d : w;
    const hall = other >= 12 && len >= 2 * MIN_ROOM + 6 && (depth === 0 || (depth < 3 && chance(0.45))) ? (chance(0.35) ? 4 : chance(0.4) ? 3 : 2) : 0;
    const taken = hall > 0 ? hall + 2 : 1;
    if (len < 2 * MIN_ROOM + taken || (depth > 1 && w * d < int(60, 150) && w < 14 && d < 14)) { rooms.push({ i0, i1, k0, k1, kind: 'room' }); return; }
    const spare = len - taken - 2 * MIN_ROOM;
    const at = (acrossX ? i0 : k0) + MIN_ROOM + Math.floor(((rand(r) + rand(r)) / 2) * (spare + 1));
    const wall = (c: number): void => { walls.push({ alongX: !acrossX, c, a: acrossX ? k0 : i0, b: acrossX ? k1 : i1, openings: [] }); };
    wall(at);
    if (hall > 0) {
      wall(at + hall + 1);
      rooms.push(acrossX ? { i0: at + 1, i1: at + 1 + hall, k0, k1, kind: 'hall' } : { i0, i1, k0: at + 1, k1: at + 1 + hall, kind: 'hall' });
    }
    if (acrossX) { split(i0, at, k0, k1, depth + 1); split(at + taken, i1, k0, k1, depth + 1); } else { split(i0, i1, k0, at, depth + 1); split(i0, i1, at + taken, k1, depth + 1); }
  };
  split(0, nx, 0, nz, 0);

  const cellsOf = (q: Room): number => (q.i1 - q.i0) * (q.k1 - q.k0);
  const atEdge = (q: Room): boolean => q.i0 === 0 || q.k0 === 0 || q.i1 === nx || q.k1 === nz;
  const plain = rooms.filter((q) => q.kind === 'room' && atEdge(q)).sort((a, b) => cellsOf(b) - cellsOf(a));
  for (const q of plain.slice(0, Math.max(1, Math.floor(plain.length * 0.28)))) q.kind = 'yard';

  const id = new Int16Array(nx * nz).fill(-1);
  rooms.forEach((q, n) => { for (let i = q.i0; i < q.i1; i++) for (let k = q.k0; k < q.k1; k++) id[i * nz + k] = n; });
  const roomAt = (i: number, k: number): number => (i < 0 || k < 0 || i >= nx || k >= nz ? -1 : id[i * nz + k]!);

  // --- doorways: enough to reach every room, then extra ones so that there are ways round ---
  const edges: Edge[] = [];
  for (const wall of walls) {
    let run = null as Edge | null;
    for (let n = wall.a; n < wall.b; n++) {
      const s0 = wall.alongX ? roomAt(n, wall.c - 1) : roomAt(wall.c - 1, n);
      const s1 = wall.alongX ? roomAt(n, wall.c + 1) : roomAt(wall.c + 1, n);
      if (s0 < 0 || s1 < 0) { run = null; continue; }
      if (run?.r === s0 && run.s === s1) run.to = n;
      else edges.push(run = { r: s0, s: s1, wall, from: n, to: n });
    }
  }
  const group = rooms.map((_, n) => n);
  const find = (n: number): number => { while (group[n] !== n) n = group[n]!; return n; };
  const reserved = new Uint8Array(nx * nz);
  const cut = (e: Edge, kind: Opening['kind']): void => {
    const margin = kind === 'door' ? 1 : 2;
    const at = int(e.from + margin, e.to - margin);
    e.wall.openings.push({ at, kind, half: kind === 'door' ? 0.9 : 1.8 });
    if (kind === 'window') return;
    // Furniture stays out of the way in.
    for (let n = at - margin; n <= at + margin; n++)
      for (const c of [-2, -1, 1, 2]) {
        const [i, k] = e.wall.alongX ? [n, e.wall.c + c] : [e.wall.c + c, n];
        if (i >= 0 && k >= 0 && i < nx && k < nz) reserved[i * nz + k] = 1;
      }
  };
  const door = (e: Edge): void => {
    const airy = [e.r, e.s].some((n) => rooms[n]!.kind === 'yard' || cellsOf(rooms[n]!) > 110);
    cut(e, e.to - e.from >= 4 && chance(airy ? 0.65 : 0.25) ? 'wide' : 'door');
  };
  const usable = shuffle(edges.filter((e) => e.to - e.from >= 2));
  const spare: Edge[] = [];
  for (const e of usable) {
    if (find(e.r) === find(e.s)) { spare.push(e); continue; }
    group[find(e.r)] = find(e.s);
    door(e);
  }
  if (rooms.some((_, n) => find(n) !== find(0))) return null;
  for (const e of spare) if (chance(0.5)) door(e); else if (e.to - e.from >= 4 && chance(0.6)) cut(e, 'window');

  // --- walls ---
  const solids: Solid[] = [];
  const add = (kind: Solid['kind'], x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void => { solids.push({ kind, x0: x0 - hx, x1: x1 - hx, y0, y1, z0: z0 - hz, z1: z1 - hz }); };
  for (const wall of walls) {
    const mid = wall.c + 0.5;
    const piece = (kind: Solid['kind'], a: number, b: number, y0: number, y1: number): void => {
      if (b - a < 0.01) return;
      if (wall.alongX) add(kind, a, b, y0, y1, mid - THICK, mid + THICK); else add(kind, mid - THICK, mid + THICK, y0, y1, a, b);
    };
    // Reach into the wall that each end meets, or stop at the edge of the level.
    let from = Math.max(0, wall.a - 0.5);
    for (const o of wall.openings.sort((p, q) => p.at - q.at)) {
      const [a, b] = [o.at + 0.5 - o.half, o.at + 0.5 + o.half];
      piece('wall', from, a, 0, WALL_HEIGHT);
      piece(o.kind === 'window' ? 'wall' : o.kind === 'wide' ? 'archway' : 'doorway', a, b, DOOR_HEIGHT, WALL_HEIGHT);
      if (o.kind === 'window') piece('lowwall', a, b, 0, SILL);
      from = b;
    }
    piece('wall', from, Math.min(wall.alongX ? nx : nz, wall.b + 0.5), 0, WALL_HEIGHT);
  }
  const roofed = new Uint8Array(nx * nz);
  for (const q of rooms) {
    if (q.kind === 'yard') continue;
    add('roof', Math.max(0, q.i0 - 0.5), Math.min(nx, q.i1 + 0.5), WALL_HEIGHT, WALL_HEIGHT + 0.2, Math.max(0, q.k0 - 0.5), Math.min(nz, q.k1 + 0.5));
    for (let i = q.i0; i < q.i1; i++) for (let k = q.k0; k < q.k1; k++) roofed[i * nz + k] = 1;
  }

  // --- furniture ---
  const used = new Uint8Array(nx * nz);
  const free = (i: number, k: number): boolean => used[i * nz + k] === 0;
  /** Claims cells unless that would block a doorway or cut the room in two. */
  const claim = (q: Room, i0: number, k0: number, w: number, d: number, keep: [number, number][] = []): boolean => {
    if (i0 < q.i0 || k0 < q.k0 || i0 + w > q.i1 || k0 + d > q.k1) return false;
    for (let i = i0; i < i0 + w; i++) for (let k = k0; k < k0 + d; k++) if (!free(i, k) || reserved[i * nz + k] !== 0) return false;
    const mark = (v: number): void => { for (let i = i0; i < i0 + w; i++) for (let k = k0; k < k0 + d; k++) used[i * nz + k] = v; };
    mark(1);
    if (keep.every(([i, k]) => i >= q.i0 && k >= q.k0 && i < q.i1 && k < q.k1 && free(i, k)) && connected(q)) return true;
    mark(0);
    return false;
  };
  const connected = (q: Room): boolean => {
    let total = 0;
    let start = -1;
    for (let i = q.i0; i < q.i1; i++) for (let k = q.k0; k < q.k1; k++) if (free(i, k)) { total++; start = i * nz + k; }
    const seen = new Set([start]);
    const todo = [start];
    while (todo.length > 0) {
      const at = todo.pop()!;
      const [i, k] = [Math.floor(at / nz), at % nz];
      for (const [a, b] of [[i + 1, k], [i - 1, k], [i, k + 1], [i, k - 1]] as const) {
        if (a < q.i0 || b < q.k0 || a >= q.i1 || b >= q.k1 || !free(a, b) || seen.has(a * nz + b)) continue;
        seen.add(a * nz + b);
        todo.push(a * nz + b);
      }
    }
    return seen.size === total;
  };
  /** A raised floor with steps along one side. */
  const platform = (q: Room, steps: number): void => {
    const along = chance(0.5);
    const [w, d] = [int(3, 5), int(3, 4)];
    const deep = d + steps;
    const i0 = int(q.i0, q.i1);
    const k0 = int(q.k0, q.k1);
    const front: [number, number][] = Array.from({ length: w }, (_, n) => (along ? [i0 + n, k0 + deep] : [i0 + deep, k0 + n]));
    if (!claim(q, i0, k0, along ? w : deep, along ? deep : w, front)) return;
    // Furniture placed later must leave the way up open. `connected` cannot see that, since it only looks at the floor.
    for (const [i, k] of front) reserved[i * nz + k] = 1;
    const y = (n: number): number => 0.375 * n;
    const box = (kind: 'platform' | 'stair', a: number, b: number, h: number): void => { if (along) add(kind, i0, i0 + w, 0, h, k0 + a, k0 + b); else add(kind, i0 + a, i0 + b, 0, h, k0, k0 + w); };
    box('platform', 0, d, y(steps + 1));
    for (let n = 0; n < steps; n++) box('stair', d + n, d + n + 1, y(steps - n));
  };
  const put = (q: Room, kind: Solid['kind'], w: number, d: number, inset: number, y1: number): void => {
    const i = int(q.i0, q.i1 - 1);
    const k = int(q.k0, q.k1 - 1);
    if (claim(q, i, k, w, d)) add(kind, i + inset, i + w - inset, 0, y1, k + inset, k + d - inset);
  };
  for (const q of rooms) {
    const n = cellsOf(q);
    if (q.kind === 'hall') { if (Math.min(q.i1 - q.i0, q.k1 - q.k0) > 2) for (let t = 0; t < n / 30; t++) put(q, 'present', 1, 1, 0.05, chance(0.5) ? 1.1 : 1.4); continue; }
    if (n > 70) for (let t = 0; t < 4; t++) if (chance(0.5)) { platform(q, q.kind === 'yard' ? 3 : 1); break; }
    for (let t = 0; t < n / 11; t++) {
      const roll = rand(r);
      if (q.kind === 'yard') {
        if (roll < 0.3) put(q, 'rock', 2, 2, -0.05, 1.9);
        else if (roll < 0.6) put(q, 'tree', 1, 1, 0, 4.5);
        else if (roll < 0.7) put(q, 'snowman', 1, 1, 0, 2.4);
        else if (roll < 0.9) { if (chance(0.5)) put(q, 'lowwall', 3, 1, 0.15, SILL); else put(q, 'lowwall', 1, 3, 0.15, SILL); } else put(q, 'present', 1, 1, 0, 1.5);
      } else if (roll < 0.4) put(q, 'present', 1, 1, 0.02, chance(0.5) ? 1.1 : 1.5);
      else if (roll < 0.65) put(q, 'lowwall', chance(0.5) ? 3 : 2, 1, 0.15, SILL);
      else if (roll < 0.8) put(q, 'lowwall', 1, 3, 0.15, SILL);
      else if (roll < 0.9 && n > 60) put(q, 'pillar', 1, 1, 0.1, WALL_HEIGHT);
      else put(q, 'bench', 2, 1, 0.1, 0.9);
    }
  }

  // --- where players and pickups appear: spread over the rooms, never close together ---
  const chosen: [number, number][] = [];
  const spot = (q: Room, apart: number): [number, number] | null => {
    for (let t = 0; t < 30; t++) {
      const [i, k] = [int(q.i0, q.i1 - 1), int(q.k0, q.k1 - 1)];
      if (!free(i, k) || chosen.some(([a, b]) => (a - i) * (a - i) + (b - k) * (b - k) < apart * apart)) continue;
      chosen.push([i, k]);
      return [i + 0.5 - hx, k + 0.5 - hz];
    }
    return null;
  };
  const spread = <T>(count: number, make: (x: number, z: number, n: number) => T): T[] => {
    const out: T[] = [];
    const list = shuffle([...rooms]);
    for (let t = 0; out.length < count && t < count * 6; t++) {
      const at = spot(list[t % list.length]!, t < count * 3 ? 3 : 2);
      if (at) out.push(make(at[0], at[1], out.length));
    }
    return out;
  };
  const spawns: SpawnSpot[] = spread(Math.max(12, size * 2 + 6), (x, z) => ({ x, y: 0, z, yaw: Math.atan2(x, z) }));
  const pickups: PickupSpot[] = spread(4 + size, (x, z, n) => ({ kind: n % 2 === 0 ? 'health' : 'ammo', x, y: 0, z }));
  if (spawns.length < Math.max(8, size + 4) || pickups.length < 4) return null;
  return finishArena({ hx, hz, solids, pickups, spawns, roofed, rooms: rooms.map((q) => ({ kind: q.kind, x0: q.i0 - hx, x1: q.i1 - hx, z0: q.k0 - hz, z1: q.k1 - hz })) });
}
