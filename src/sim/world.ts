import {
  COUNTDOWN_TICKS, DT, EYE_HEIGHT, HEALTH_AMOUNT, HISTORY, HIT_HALF, KNOCKBACK, LAUNCHER, MAX_HP, MAX_REWIND, PICKUP_TICKS,
  PLAYER_HEIGHT, PROJECTILE_RADIUS, PROJECTILE_SPEED, PROJECTILE_TTL, PROTECT_TICKS, RESPAWN_TICKS, SCORE_LIMIT, SELF_SPLASH,
  SPLASH_MIN, SPLASH_RADIUS, WEAPONS, type WeaponId,
} from './constants';
import { canSee, playerBox, rayArena, rayBox, type Arena, type Box } from './arena';
import { arenaFor } from './maps';
import { clamp, lerp, rand, viewDir } from './math';
import { newPlayer, placePlayer, stepPlayer } from './player';
import type { PlayerInput, PlayerState, Rules, SimEvent, Slot, Vec3, World } from './types';

export const eyeOf = (p: { x: number; y: number; z: number }): Vec3 => [p.x, p.y + EYE_HEIGHT, p.z];
export const hitBox = (x: number, y: number, z: number): Box => playerBox(x, y, z, HIT_HALF);

export const makeRules = (size: number, teams = false): Rules => {
  const two = teams && size > 2;
  // Chosen so that matches of every size last about as long.
  return { size, teams: two, limit: two ? SCORE_LIMIT * Math.ceil(size / 2) : size > 4 ? 20 : size > 2 ? 15 : SCORE_LIMIT };
};
export const hostile = (w: { readonly team: readonly number[] }, a: Slot, b: Slot): boolean => w.team[a] !== w.team[b];

export function createWorld(seed: number, rules: Rules = makeRules(2), map = 0): World {
  const arena = arenaFor(map, rules.size);
  const slots = Array.from({ length: rules.size }, (_, i) => i);
  const w: World = {
    tick: 0, rng: seed | 0, phase: 'countdown', phaseTicks: COUNTDOWN_TICKS, winner: -1, rules, map, arena, human: slots.map(() => false),
    players: slots.map(newPlayer), team: slots.map((i) => (rules.teams ? i % 2 : i)), scores: [],
    projectiles: [], pickups: arena.pickups.map(() => 0), nextId: 1, history: [],
  };
  resetMatch(w, []);
  return w;
}

/** Starts a fresh match in place, with whoever is present, on the same level or a new one. The tick counter keeps running so network clocks stay valid. */
export function resetMatch(w: World, events: SimEvent[], map = w.map): void {
  const arena = arenaFor(map, w.rules.size);
  w.map = map;
  w.arena = arena;
  w.phase = 'countdown';
  w.phaseTicks = COUNTDOWN_TICKS;
  w.winner = -1;
  w.players = w.players.map((p) => ({ ...newPlayer(), present: p.present }));
  w.scores = Array.from({ length: w.rules.teams ? 2 : w.rules.size }, () => 0);
  w.projectiles = [];
  w.pickups = arena.pickups.map(() => 0);
  w.history = [];
  events.push({ k: 'start' });
  w.players.forEach((p, s) => { if (p.present) spawn(w, s, events); });
}

/** Puts a new player in a slot, dropping whatever was there. They join a running match at once. */
export function fillSlot(w: World, slot: Slot, events: SimEvent[]): void {
  clearSlot(w, slot);
  w.players[slot]!.present = true;
  if (w.phase === 'countdown' || w.phase === 'playing') spawn(w, slot, events);
}
export function clearSlot(w: World, slot: Slot): void {
  w.players[slot] = { ...newPlayer(), present: false };
  if (!w.rules.teams) w.scores[slot] = 0;
}

/** Swaps the teams of two slots. During play both come back after the usual delay, so switching is no escape. */
export function swapTeams(w: World, a: Slot, b: Slot, events: SimEvent[]): void {
  [w.team[a], w.team[b]] = [w.team[b]!, w.team[a]!];
  for (const s of [a, b]) {
    const p = w.players[s]!;
    if (!p.present) continue;
    if (w.phase === 'countdown') spawn(w, s, events);
    else if (w.phase === 'playing' && p.alive) { p.alive = false; p.respawn = RESPAWN_TICKS; p.vx = p.vz = 0; }
  }
}

function spawn(w: World, slot: Slot, events: SimEvent[]): void {
  const { arena } = w;
  const others = w.players.filter((q, i) => i !== slot && q.alive);
  const foes = w.players.filter((q, i) => q.alive && hostile(w, i, slot));
  const scored = arena.spawns.map((s) => {
    // Far from the nearest enemy, preferably out of everyone's sight, and never on top of anybody.
    let v = foes.length > 0 ? Infinity : 0;
    for (const f of foes) v = Math.min(v, Math.hypot(s.x - f.x, s.z - f.z) + (canSee(arena, eyeOf(s), eyeOf(f)) ? 0 : 12));
    if (others.some((q) => Math.hypot(s.x - q.x, s.y - q.y, s.z - q.z) < 1.5)) v -= 100;
    return { s, v: v + rand(w) * 8 };
  });
  const { s } = scored.reduce((a, b) => (b.v > a.v ? b : a));
  const p = w.players[slot]!;
  placePlayer(p, s.x, s.y, s.z, s.yaw);
  p.protect = PROTECT_TICKS;
  events.push({ k: 'spawn', p: slot, yaw: s.yaw });
}

function damage(w: World, from: Slot, to: Slot, amount: number, weapon: WeaponId, at: { x: number; z: number }, events: SimEvent[]): void {
  const t = w.players[to]!;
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
  events.push({ k: 'kill', p: from, t: to, w: weapon });
  let scorer = w.team[from]!;
  if (from !== to) w.players[from]!.kills++;
  else if (w.scores.length === 2) scorer = 1 - scorer; // with one opposing side, a self-kill is its point
  else { w.scores[scorer] = Math.max(0, w.scores[scorer]! - 1); return; }
  if (++w.scores[scorer]! >= w.rules.limit) {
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

export interface Target { slot: Slot; box: Box }
export interface Trace { end: Vec3; hit: Slot | -1; dist: number }
/** Casts every pellet of one hitscan shot. Each stops at the nearest wall or target. */
export function traceShot(p: PlayerState, rng: { rng: number }, targets: readonly Target[], arena: Arena): Trace[] {
  const def = WEAPONS[p.weapon];
  const o = eyeOf(p);
  const out: Trace[] = [];
  for (let i = 0; i < def.pellets; i++) {
    const r = Math.sqrt(rand(rng)) * def.spread;
    const a = rand(rng) * Math.PI * 2;
    const d = viewDir(p.yaw + (Math.cos(a) * r) / Math.max(0.2, Math.cos(p.pitch)), p.pitch + Math.sin(a) * r);
    let dist = rayArena(arena, o, d);
    let hit: Slot | -1 = -1;
    for (const t of targets) {
      const body = rayBox(o, d, t.box);
      if (body < dist) { dist = body; hit = t.slot; }
    }
    out.push({ end: [o[0] + d[0] * dist, o[1] + d[1] * dist, o[2] + d[2] * dist], hit, dist });
  }
  return out;
}

/** Where a player was `ticks` ago, never further back than MAX_REWIND or the last respawn. */
export function rewound(w: World, slot: Slot, ticks: number): Vec3 {
  const p = w.players[slot]!;
  const back = clamp(Number.isFinite(ticks) ? ticks : 0, 0, MAX_REWIND);
  const now: Vec3 = [p.x, p.y, p.z];
  if (back === 0) return now;
  const at = w.tick - back;
  const lo = Math.floor(at);
  const get = (t: number): Vec3 | null => {
    const h = w.history[t % HISTORY];
    return h?.tick === t ? h.pos[slot] ?? null : null;
  };
  const a = get(lo);
  const b = lo + 1 >= w.tick ? now : get(lo + 1);
  if (!a || !b || Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > 2) return b ?? now;
  const f = at - lo;
  return [lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f)];
}

function fire(w: World, slot: Slot, rewind: number, events: SimEvent[]): void {
  const p = w.players[slot]!;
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
  const targets: Target[] = [];
  w.players.forEach((q, i) => { if (q.alive && hostile(w, i, slot)) targets.push({ slot: i, box: hitBox(...rewound(w, i, rewind)) }); });
  const traces = traceShot(p, w, targets, w.arena);
  events.push({ k: 'shot', p: slot, w: p.weapon, o, ends: traces.map((t) => t.end) });
  for (const { slot: to } of targets) {
    const total = traces.reduce((s, t) => s + (t.hit === to ? WEAPONS[p.weapon].damage * falloff(p.weapon, t.dist) : 0), 0);
    if (total > 0) damage(w, slot, to, total, p.weapon, p, events);
  }
}

function explode(w: World, owner: Slot, at: Vec3, id: number, events: SimEvent[]): void {
  events.push({ k: 'boom', at, id });
  for (let slot = 0; slot < w.players.length; slot++) {
    const p = w.players[slot]!;
    // Splash spares teammates, but never the one who fired.
    if (!p.alive || (slot !== owner && !hostile(w, slot, owner))) continue;
    const b = hitBox(p.x, p.y, p.z);
    const near: Vec3 = [clamp(at[0], b.x0, b.x1), clamp(at[1], b.y0, b.y1), clamp(at[2], b.z0, b.z1)];
    const dist = Math.hypot(near[0] - at[0], near[1] - at[1], near[2] - at[2]);
    if (dist > SPLASH_RADIUS) continue;
    const exposed = [0.2, PLAYER_HEIGHT / 2, PLAYER_HEIGHT - 0.1].some((h) => canSee(w.arena, at, [p.x, p.y + h, p.z]));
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

function stepProjectiles(w: World, events: SimEvent[]): void {
  const live = w.projectiles;
  w.projectiles = [];
  const step = PROJECTILE_SPEED * DT;
  for (const q of live) {
    const o: Vec3 = [q.x, q.y, q.z];
    const d: Vec3 = [q.vx / PROJECTILE_SPEED, q.vy / PROJECTILE_SPEED, q.vz / PROJECTILE_SPEED];
    let t = rayArena(w.arena, o, d, step + PROJECTILE_RADIUS) - PROJECTILE_RADIUS;
    for (let i = 0; i < w.players.length; i++) {
      const foe = w.players[i]!;
      if (!foe.alive || !hostile(w, i, q.owner)) continue;
      const b = hitBox(foe.x, foe.y, foe.z);
      const r = PROJECTILE_RADIUS;
      t = Math.min(t, rayBox(o, d, { x0: b.x0 - r, x1: b.x1 + r, y0: b.y0 - r, y1: b.y1 + r, z0: b.z0 - r, z1: b.z1 + r }));
    }
    const go = clamp(t, 0, step);
    q.x += d[0] * go;
    q.y += d[1] * go;
    q.z += d[2] * go;
    if (t < step - 1e-9 || --q.ttl <= 0) explode(w, q.owner, [q.x, q.y, q.z], q.id, events);
    else if (w.phase === 'playing') w.projectiles.push(q);
  }
  if (w.phase === 'over') w.projectiles = [];
}

/** Every slot once, starting from a different one each tick so that nobody always goes first. */
const order = (w: World): Slot[] => w.players.map((_, i) => (i + w.tick) % w.players.length);

function stepPickups(w: World, events: SimEvent[]): void {
  w.arena.pickups.forEach((spot, i) => {
    if (w.pickups[i]! > 0) { w.pickups[i]!--; return; }
    for (const slot of order(w)) {
      const p = w.players[slot]!;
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
 * `rewind[s]` is how many ticks behind the present slot s was seeing the others when it acted.
 */
export function stepWorld(w: World, inputs: readonly PlayerInput[], rewind: readonly number[] = []): SimEvent[] {
  const events: SimEvent[] = [];
  w.tick++;
  if (w.phase === 'countdown') {
    w.players.forEach((p, s) => { if (p.present) p.weapon = inputs[s]!.weapon; });
    if (--w.phaseTicks <= 0) w.phase = 'playing';
  } else if (w.phase === 'playing') {
    const fired: Slot[] = [];
    for (const s of order(w)) {
      const p = w.players[s]!;
      if (!p.present) continue;
      if (p.alive) {
        if (stepPlayer(p, inputs[s]!, w.arena)) fired.push(s);
      } else if (--p.respawn <= 0) spawn(w, s, events);
    }
    for (const s of fired) if (w.phase === 'playing') fire(w, s, rewind[s] ?? 0, events);
    stepProjectiles(w, events);
    if (w.phase === 'playing') stepPickups(w, events);
  }
  w.history[w.tick % HISTORY] = { tick: w.tick, pos: w.players.map((p) => [p.x, p.y, p.z]) };
  return events;
}
