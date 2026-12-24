import {
  COUNTDOWN_TICKS, DT, EYE_HEIGHT, HEALTH_AMOUNT, HISTORY, HIT_HALF, KNOCKBACK, LAUNCHER, MAX_HP, MAX_REWIND, PICKUP_TICKS,
  PLAYER_HEIGHT, PROJECTILE_RADIUS, PROJECTILE_SPEED, PROJECTILE_TTL, PROTECT_TICKS, RESPAWN_TICKS, SCORE_LIMIT, SELF_SPLASH,
  SPLASH_MIN, SPLASH_RADIUS, WEAPONS, type WeaponId,
} from './constants';
import { ARENA, canSee, playerBox, rayArena, rayBox, type Arena, type Box } from './arena';
import { clamp, lerp, rand, viewDir } from './math';
import { newPlayer, placePlayer, stepPlayer } from './player';
import type { PlayerInput, PlayerState, SimEvent, Slot, Vec3, World } from './types';

export const other = (s: Slot): Slot => (s === 0 ? 1 : 0);
export const eyeOf = (p: { x: number; y: number; z: number }): Vec3 => [p.x, p.y + EYE_HEIGHT, p.z];
export const hitBox = (x: number, y: number, z: number): Box => playerBox(x, y, z, HIT_HALF);

export function createWorld(seed: number, arena: Arena = ARENA): World {
  const w: World = {
    tick: 0, rng: seed | 0, phase: 'countdown', phaseTicks: COUNTDOWN_TICKS, winner: -1,
    players: [newPlayer(), newPlayer()], projectiles: [], pickups: arena.pickups.map(() => 0), nextId: 1, history: [],
  };
  resetMatch(w, [], arena);
  return w;
}

/** Starts a fresh match in place. The tick counter keeps running so network clocks stay valid. */
export function resetMatch(w: World, events: SimEvent[], arena: Arena = ARENA): void {
  w.phase = 'countdown';
  w.phaseTicks = COUNTDOWN_TICKS;
  w.winner = -1;
  w.players = [newPlayer(), newPlayer()];
  w.projectiles = [];
  w.pickups = arena.pickups.map(() => 0);
  w.history = [];
  events.push({ k: 'start' });
  spawn(w, 0, events, arena);
  spawn(w, 1, events, arena);
}

function spawn(w: World, slot: Slot, events: SimEvent[], arena: Arena): void {
  const foe = w.players[other(slot)];
  const scored = arena.spawns.map((s) => {
    if (!foe.alive) return { s, v: rand(w) };
    const hidden = !canSee(arena, eyeOf(s), eyeOf(foe));
    return { s, v: Math.hypot(s.x - foe.x, s.z - foe.z) + (hidden ? 12 : 0) + rand(w) * 8 };
  });
  const { s } = scored.reduce((a, b) => (b.v > a.v ? b : a));
  const p = w.players[slot];
  placePlayer(p, s.x, s.y, s.z, s.yaw);
  p.protect = PROTECT_TICKS;
  events.push({ k: 'spawn', p: slot, yaw: s.yaw });
}

function damage(w: World, from: Slot, to: Slot, amount: number, weapon: WeaponId, at: { x: number; z: number }, events: SimEvent[]): void {
  const t = w.players[to];
  if (!t.alive || t.protect > 0 || w.phase !== 'playing') return;
  const d = Math.min(t.hp, Math.round(amount));
  if (d <= 0) return;
  t.hp -= d;
  events.push({ k: 'hit', p: from, t: to, d, x: at.x, z: at.z });
  if (t.hp > 0) return;
  t.alive = false;
  t.deaths++;
  t.respawn = RESPAWN_TICKS;
  t.vx = t.vz = 0;
  // A self-kill scores for the opponent, so it always moves the match towards its end.
  const scorer = from === to ? other(to) : from;
  w.players[scorer].kills++;
  events.push({ k: 'kill', p: from, t: to, w: weapon });
  if (w.players[scorer].kills >= SCORE_LIMIT) {
    w.phase = 'over';
    w.phaseTicks = 0;
    w.winner = scorer;
    w.projectiles = [];
    events.push({ k: 'end', winner: scorer });
  }
}

const falloff = (weapon: WeaponId, dist: number): number => {
  const [a, b, min] = WEAPONS[weapon].falloff;
  return lerp(1, min, clamp((dist - a) / (b - a), 0, 1));
};

export interface Trace { end: Vec3; hit: boolean; dist: number }
/** Casts every pellet of one hitscan shot against the arena and an optional target box. */
export function traceShot(p: PlayerState, rng: { rng: number }, target: Box | null, arena: Arena = ARENA): Trace[] {
  const def = WEAPONS[p.weapon];
  const o = eyeOf(p);
  const out: Trace[] = [];
  for (let i = 0; i < def.pellets; i++) {
    const r = Math.sqrt(rand(rng)) * def.spread;
    const a = rand(rng) * Math.PI * 2;
    const d = viewDir(p.yaw + (Math.cos(a) * r) / Math.max(0.2, Math.cos(p.pitch)), p.pitch + Math.sin(a) * r);
    const wall = rayArena(arena, o, d);
    const body = target ? rayBox(o, d, target) : Infinity;
    const dist = Math.min(wall, body);
    out.push({ end: [o[0] + d[0] * dist, o[1] + d[1] * dist, o[2] + d[2] * dist], hit: body < wall, dist });
  }
  return out;
}

/** Where a player was `ticks` ago, never further back than MAX_REWIND or the last respawn. */
export function rewound(w: World, slot: Slot, ticks: number): Vec3 {
  const p = w.players[slot];
  const back = clamp(Number.isFinite(ticks) ? ticks : 0, 0, MAX_REWIND);
  const now: Vec3 = [p.x, p.y, p.z];
  if (back === 0) return now;
  const at = w.tick - back;
  const lo = Math.floor(at);
  const get = (t: number): Vec3 | null => {
    const h = w.history[t % HISTORY];
    return h?.tick === t ? h.pos[slot] : null;
  };
  const a = get(lo);
  const b = lo + 1 >= w.tick ? now : get(lo + 1);
  if (!a || !b || Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > 2) return b ?? now;
  const f = at - lo;
  return [lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f)];
}

function fire(w: World, slot: Slot, rewind: number, events: SimEvent[], arena: Arena): void {
  const p = w.players[slot];
  const o = eyeOf(p);
  if (p.weapon === LAUNCHER) {
    const d = viewDir(p.yaw, p.pitch);
    w.projectiles.push({
      id: w.nextId++, owner: slot, x: o[0], y: o[1] - 0.1, z: o[2],
      vx: d[0] * PROJECTILE_SPEED, vy: d[1] * PROJECTILE_SPEED, vz: d[2] * PROJECTILE_SPEED, ttl: PROJECTILE_TTL,
    });
    events.push({ k: 'shot', p: slot, w: p.weapon, o, ends: [] });
    return;
  }
  const foeSlot = other(slot);
  const foe = w.players[foeSlot];
  const traces = traceShot(p, w, foe.alive ? hitBox(...rewound(w, foeSlot, rewind)) : null, arena);
  events.push({ k: 'shot', p: slot, w: p.weapon, o, ends: traces.map((t) => t.end) });
  const total = traces.reduce((s, t) => s + (t.hit ? WEAPONS[p.weapon].damage * falloff(p.weapon, t.dist) : 0), 0);
  damage(w, slot, foeSlot, total, p.weapon, p, events);
}

function explode(w: World, owner: Slot, at: Vec3, id: number, events: SimEvent[], arena: Arena): void {
  events.push({ k: 'boom', at, id });
  for (const slot of [0, 1] as const) {
    const p = w.players[slot];
    if (!p.alive) continue;
    const b = hitBox(p.x, p.y, p.z);
    const near: Vec3 = [clamp(at[0], b.x0, b.x1), clamp(at[1], b.y0, b.y1), clamp(at[2], b.z0, b.z1)];
    const dist = Math.hypot(near[0] - at[0], near[1] - at[1], near[2] - at[2]);
    if (dist > SPLASH_RADIUS) continue;
    const exposed = [0.2, PLAYER_HEIGHT / 2, PLAYER_HEIGHT - 0.1].some((h) => canSee(arena, at, [p.x, p.y + h, p.z]));
    if (!exposed) continue;
    const k = lerp(1, SPLASH_MIN, dist / SPLASH_RADIUS);
    if (p.protect === 0) {
      const dx = p.x - at[0];
      const dy = p.y + PLAYER_HEIGHT / 2 - at[1];
      const dz = p.z - at[2];
      const len = Math.max(0.3, Math.hypot(dx, dy, dz));
      p.vx += (dx / len) * KNOCKBACK * k;
      p.vy = Math.min(p.vy + (Math.max(0.3, dy / len)) * KNOCKBACK * k * 0.8, 12);
      p.vz += (dz / len) * KNOCKBACK * k;
      p.grounded = false;
    }
    damage(w, owner, slot, WEAPONS[LAUNCHER].damage * k * (slot === owner ? SELF_SPLASH : 1), LAUNCHER, { x: at[0], z: at[2] }, events);
  }
}

function stepProjectiles(w: World, events: SimEvent[], arena: Arena): void {
  const live = w.projectiles;
  w.projectiles = [];
  const step = PROJECTILE_SPEED * DT;
  for (const q of live) {
    const o: Vec3 = [q.x, q.y, q.z];
    const d: Vec3 = [q.vx / PROJECTILE_SPEED, q.vy / PROJECTILE_SPEED, q.vz / PROJECTILE_SPEED];
    const foe = w.players[other(q.owner)];
    let t = rayArena(arena, o, d, step + PROJECTILE_RADIUS) - PROJECTILE_RADIUS;
    if (foe.alive) {
      const b = hitBox(foe.x, foe.y, foe.z);
      const r = PROJECTILE_RADIUS;
      t = Math.min(t, rayBox(o, d, { x0: b.x0 - r, x1: b.x1 + r, y0: b.y0 - r, y1: b.y1 + r, z0: b.z0 - r, z1: b.z1 + r }));
    }
    const go = clamp(t, 0, step);
    q.x += d[0] * go;
    q.y += d[1] * go;
    q.z += d[2] * go;
    if (t < step - 1e-9 || --q.ttl <= 0) explode(w, q.owner, [q.x, q.y, q.z], q.id, events, arena);
    else if (w.phase === 'playing') w.projectiles.push(q);
  }
  if (w.phase === 'over') w.projectiles = [];
}

function stepPickups(w: World, events: SimEvent[], arena: Arena): void {
  arena.pickups.forEach((spot, i) => {
    if (w.pickups[i]! > 0) { w.pickups[i]!--; return; }
    for (const slot of w.tick % 2 === 0 ? ([0, 1] as const) : ([1, 0] as const)) {
      const p = w.players[slot];
      if (!p.alive || Math.abs(p.y - spot.y) > 1.2 || Math.hypot(p.x - spot.x, p.z - spot.z) > 1) continue;
      if (spot.kind === 'health') {
        if (p.hp >= MAX_HP) continue;
        p.hp = Math.min(MAX_HP, p.hp + HEALTH_AMOUNT);
      } else {
        if (WEAPONS.every((d, k) => p.reserve[k as WeaponId] >= d.reserveMax)) continue;
        WEAPONS.forEach((d, k) => { p.reserve[k as WeaponId] = Math.min(d.reserveMax, p.reserve[k as WeaponId] + d.pickup); });
      }
      w.pickups[i] = PICKUP_TICKS[spot.kind];
      events.push({ k: 'pickup', p: slot, i });
      break;
    }
  });
}

/**
 * Advances the world one tick and returns what happened.
 * `rewind[s]` is how many ticks behind the present slot s was seeing its opponent when it acted.
 */
export function stepWorld(w: World, inputs: readonly [PlayerInput, PlayerInput], rewind: readonly [number, number] = [0, 0], arena: Arena = ARENA): SimEvent[] {
  const events: SimEvent[] = [];
  w.tick++;
  if (w.phase === 'countdown') {
    for (const s of [0, 1] as const) {
      w.players[s].weapon = inputs[s].weapon;
    }
    if (--w.phaseTicks <= 0) w.phase = 'playing';
  } else if (w.phase === 'playing') {
    const fired: Slot[] = [];
    // Alternate order so neither slot always resolves first.
    const order: readonly Slot[] = w.tick % 2 === 0 ? [0, 1] : [1, 0];
    for (const s of order) {
      const p = w.players[s];
      if (p.alive) {
        if (stepPlayer(p, inputs[s], arena)) fired.push(s);
      } else if (--p.respawn <= 0) spawn(w, s, events, arena);
    }
    for (const s of fired) if (w.phase === 'playing') fire(w, s, rewind[s], events, arena);
    stepProjectiles(w, events, arena);
    if (w.phase === 'playing') stepPickups(w, events, arena);
  }
  const [a, b] = w.players;
  w.history[w.tick % HISTORY] = { tick: w.tick, pos: [[a.x, a.y, a.z], [b.x, b.y, b.z]] };
  return events;
}
