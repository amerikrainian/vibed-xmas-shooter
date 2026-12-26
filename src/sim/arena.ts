import { PLAYER_HALF, PLAYER_HEIGHT } from './constants';
import type { Vec3 } from './types';

/** Index margin: every solid a player box centred in a one-metre cell could touch. */
const CELL_PAD = PLAYER_HALF + 0.05;

export type SolidKind = 'balcony' | 'slab' | 'pillar' | 'stair' | 'rock' | 'lowwall' | 'present' | 'snowman' | 'tree'
  | 'wall' | 'doorway' | 'archway' | 'roof' | 'platform' | 'bench';
export interface Box { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number }
export interface Solid extends Box { kind: SolidKind }
export interface PickupSpot { kind: 'health' | 'ammo'; x: number; y: number; z: number }
export interface SpawnSpot { x: number; y: number; z: number; yaw: number }
export interface RoomArea { kind: 'room' | 'hall' | 'yard'; x0: number; x1: number; z0: number; z1: number }
export interface Arena {
  hx: number;
  hz: number;
  solids: Solid[];
  /** By one-metre cell, row by row along x: the solids that anything in the cell could touch. */
  cells: Solid[][];
  pickups: PickupSpot[];
  spawns: SpawnSpot[];
  /** Generated levels only: the floor plan, and which cells (x * depth + z) have a roof. */
  rooms: RoomArea[];
  roofed: Uint8Array;
}
/** Adds the cell index to a finished layout. */
export function finishArena(a: Omit<Arena, 'cells'>): Arena {
  const nx = a.hx * 2;
  const nz = a.hz * 2;
  const cells: Solid[][] = Array.from({ length: nx * nz }, () => []);
  const at = (v: number, n: number): number => Math.min(n - 1, Math.max(0, Math.floor(v)));
  for (const s of a.solids)
    for (let k = at(s.z0 - CELL_PAD + a.hz, nz); k <= at(s.z1 + CELL_PAD + a.hz, nz); k++)
      for (let i = at(s.x0 - CELL_PAD + a.hx, nx); i <= at(s.x1 + CELL_PAD + a.hx, nx); i++) cells[k * nx + i]!.push(s);
  return { ...a, cells };
}

const UPPER = 3;
const STEPS = 8;
const STEP_DEPTH = 0.6;

function build(): Arena {
  const solids: Solid[] = [];
  const add = (kind: SolidKind, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void => {
    solids.push({ kind, x0, x1, y0, y1, z0, z1 });
  };
  /** Adds a solid and its twin under a half turn about the centre: the arena's symmetry. */
  const both: typeof add = (kind, x0, x1, y0, y1, z0, z1) => {
    add(kind, x0, x1, y0, y1, z0, z1);
    add(kind, -x1, -x0, y0, y1, -z1, -z0);
  };
  const stairs = (x0: number, x1: number, z: number): void => {
    for (let i = 0; i < STEPS - 1; i++)
      both('stair', x0, x1, 0, UPPER - ((i + 1) * UPPER) / STEPS, z + i * STEP_DEPTH, z + (i + 1) * STEP_DEPTH);
  };

  add('slab', -4, 4, UPPER - 0.4, UPPER, -4, 4);
  both('pillar', 3.2, 4, 0, UPPER - 0.4, 3.2, 4);
  both('pillar', -4, -3.2, 0, UPPER - 0.4, 3.2, 4);
  stairs(-1.5, 1.5, 4);
  both('balcony', -20, -15, 0, UPPER, -5, 5);
  both('slab', -15, -4, UPPER - 0.4, UPPER, -1.25, 1.25);
  stairs(-20, -17.5, 5);

  both('lowwall', -4, -1.7, UPPER, UPPER + 0.95, 3.5, 4);
  both('present', -16.4, -15.2, UPPER, UPPER + 1.15, 2.5, 3.7);
  both('rock', -11.5, -8.5, 0, 2.2, 5.5, 8);
  both('lowwall', -9, -5, 0, 1.1, -8.3, -7.7);
  both('lowwall', 9.7, 10.3, 0, 1.1, 2.6, 5.4);
  both('present', -13, -11.4, 0, 1.6, -10.6, -9);
  both('present', -11.4, -10.3, 0, 1.1, -10.4, -9.3);
  both('snowman', 5.5, 6.5, 0, 2.4, 6, 7);
  both('tree', 12.3, 13.7, 0, 4.5, 9.3, 10.7);

  const pickups: PickupSpot[] = [
    { kind: 'health', x: 0, y: 0, z: 0 },
    { kind: 'ammo', x: 0, y: UPPER, z: 0 },
  ];
  const spawns: SpawnSpot[] = [];
  for (const s of [1, -1]) {
    pickups.push(
      { kind: 'health', x: -17.5 * s, y: UPPER, z: 0 },
      { kind: 'health', x: -7 * s, y: 0, z: 11 * s },
      { kind: 'ammo', x: -13 * s, y: 0, z: -6 * s },
    );
    for (const [x, y, z] of [[-18.5, 0, 12], [-13, 0, 12.5], [-18, 0, -12], [-17.5, UPPER, -3], [-3, 0, -12.5], [-10.5, 0, 0]] as Vec3[])
      spawns.push({ x: x * s, y, z: z * s, yaw: Math.atan2(x * s, z * s) });
  }
  const hx = 20;
  const hz = 14;
  return finishArena({ hx, hz, solids, pickups, spawns, rooms: [], roofed: new Uint8Array(hx * hz * 4) });
}

/** The hand-made level, map 0. */
export const ARENA: Arena = build();

const EPS = 1e-6;
export const playerBox = (x: number, y: number, z: number, half = PLAYER_HALF): Box => ({
  x0: x - half, x1: x + half, y0: y, y1: y + PLAYER_HEIGHT, z0: z - half, z1: z + half,
});
export const overlaps = (a: Box, b: Box): boolean =>
  a.x0 < b.x1 - EPS && a.x1 > b.x0 + EPS && a.y0 < b.y1 - EPS && a.y1 > b.y0 + EPS && a.z0 < b.z1 - EPS && a.z1 > b.z0 + EPS;

/** The solids that can touch a player standing at x, z. */
export const solidsNear = (arena: Arena, x: number, z: number): readonly Solid[] => {
  const i = Math.min(arena.hx * 2 - 1, Math.max(0, Math.floor(x + arena.hx)));
  const k = Math.min(arena.hz * 2 - 1, Math.max(0, Math.floor(z + arena.hz)));
  return arena.cells[k * arena.hx * 2 + i]!;
};

export const underRoof = (arena: Arena, x: number, z: number): boolean => arena.roofed[Math.floor(x + arena.hx) * arena.hz * 2 + Math.floor(z + arena.hz)] === 1;

export const blocked = (arena: Arena, x: number, y: number, z: number): boolean => {
  const near = solidsNear(arena, x, z);
  if (near.length === 0) return false;
  const b = playerBox(x, y, z);
  for (const s of near) if (overlaps(b, s)) return true;
  return false;
};

/** Highest surface at or below `maxY` under the player's footprint. */
export function supportBelow(arena: Arena, x: number, z: number, maxY: number): number {
  let top = 0;
  for (const s of solidsNear(arena, x, z))
    if (s.y1 <= maxY + EPS && s.y1 > top && x - PLAYER_HALF < s.x1 - EPS && x + PLAYER_HALF > s.x0 + EPS && z - PLAYER_HALF < s.z1 - EPS && z + PLAYER_HALF > s.z0 + EPS)
      top = s.y1;
  return top;
}

/** Distance along a normalised ray to a box, 0 when starting inside, Infinity on a miss. */
export function rayBox(o: Vec3, d: Vec3, b: Box): number {
  let near = 0;
  let far = Infinity;
  for (let i = 0; i < 3; i++) {
    const oi = o[i]!;
    const di = d[i]!;
    const lo = i === 0 ? b.x0 : i === 1 ? b.y0 : b.z0;
    const hi = i === 0 ? b.x1 : i === 1 ? b.y1 : b.z1;
    if (di < 1e-12 && di > -1e-12) {
      if (oi < lo || oi > hi) return Infinity;
      continue;
    }
    const t0 = (di > 0 ? lo - oi : hi - oi) / di;
    const t1 = (di > 0 ? hi - oi : lo - oi) / di;
    if (t0 > near) near = t0;
    if (t1 < far) far = t1;
    if (near > far) return Infinity;
  }
  return near;
}

/** Distance to the first solid, the floor, or the arena boundary. Always finite inside the arena. */
export function rayArena(arena: Arena, o: Vec3, d: Vec3, max = 100): number {
  let t = max;
  if (d[1] < 0) t = Math.min(t, Math.max(0, -o[1] / d[1]));
  if (d[0] !== 0) t = Math.min(t, Math.max(0, ((d[0] > 0 ? arena.hx : -arena.hx) - o[0]) / d[0]));
  if (d[2] !== 0) t = Math.min(t, Math.max(0, ((d[2] > 0 ? arena.hz : -arena.hz) - o[2]) / d[2]));
  // Walk the cells along the ray and stop at the first one that ends beyond the nearest hit.
  const nx = arena.hx * 2;
  const nz = arena.hz * 2;
  const x = o[0] + arena.hx;
  const z = o[2] + arena.hz;
  let i = Math.min(nx - 1, Math.max(0, Math.floor(x)));
  let k = Math.min(nz - 1, Math.max(0, Math.floor(z)));
  const si = d[0] > 0 ? 1 : -1;
  const sk = d[2] > 0 ? 1 : -1;
  const di = d[0] === 0 ? Infinity : Math.abs(1 / d[0]);
  const dk = d[2] === 0 ? Infinity : Math.abs(1 / d[2]);
  let ti = d[0] === 0 ? Infinity : (i + (si > 0 ? 1 : 0) - x) / d[0];
  let tk = d[2] === 0 ? Infinity : (k + (sk > 0 ? 1 : 0) - z) / d[2];
  for (;;) {
    for (const s of arena.cells[k * nx + i]!) { const h = rayBox(o, d, s); if (h < t) t = h; }
    const end = ti < tk ? ti : tk;
    if (t <= end) return t;
    if (ti < tk) { i += si; ti += di; if (i < 0 || i >= nx) return t; } else { k += sk; tk += dk; if (k < 0 || k >= nz) return t; }
  }
}

export function canSee(arena: Arena, a: Vec3, b: Vec3): boolean {
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(...d);
  if (len < 1e-6) return true;
  return rayArena(arena, a, [d[0] / len, d[1] / len, d[2] / len], len) >= len - 1e-3;
}
