import { MAX_HP, MAX_PLAYERS, type WeaponId } from '../sim/constants';
import { MAX_MAP } from '../sim/mapgen';
import { newPlayer } from '../sim/player';
import { validFriendCode } from './codes';
import { MAX_NAME, cleanName, type Seat } from './session';
import type { Phase, PlayerInput, PlayerState, Projectile, Rules, SimEvent, Slot, Team, Vec3, World } from '../sim/types';

export const PROTOCOL = 3;
export const MAX_STATE_CHARS = 6000;
export const MAX_EVENT_CHARS = 32000;
/** Most events in one message; the host splits longer lists. */
export const MAX_EVENTS = 64;

export interface WireInput { seq: number; view: number; input: PlayerInput }
export interface InputPacket { ts: number; inputs: WireInput[] }
export interface Snapshot {
  tick: number;
  ack: number;
  echo: number;
  paused: boolean;
  phase: Phase;
  phaseTicks: number;
  winner: Team | -1;
  rules: Rules;
  /** Which level this is; see `arenaFor`. */
  map: number;
  team: Team[];
  scores: number[];
  /** Only the receiver's own entry is complete. The rest carry what is needed to draw and hear them. */
  players: PlayerState[];
  projectiles: Projectile[];
  pickups: number[];
}
export type RejectReason = 'full' | 'version';
export type Message =
  | { t: 'hello'; v: number; token: string; name: string }
  | { t: 'welcome'; token: string; slot: Slot }
  | { t: 'roster'; seats: Seat[] }
  | { t: 'reject'; reason: RejectReason }
  | { t: 'events'; ev: SimEvent[] }
  /** Sent by the guest of a duel without a code, and answered by the host with one. */
  | { t: 'pair'; id: string; code: string }
  | { t: 'team' } | { t: 'rematch' } | { t: 'away' } | { t: 'back' } | { t: 'bye' };

const PHASES: readonly Phase[] = ['waiting', 'countdown', 'playing', 'over'];
const KINDS: readonly Seat['kind'][] = ['human', 'absent', 'bot', 'empty'];
const r2 = (n: number): number => Math.round(n * 100) / 100;
const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const r4 = (n: number): number => Math.round(n * 10000) / 10000;

// --- encoding ---------------------------------------------------------------------------------

export const encodeInputs = (p: InputPacket): string =>
  JSON.stringify([p.ts, ...p.inputs.map(({ seq, view, input: i }) => [
    seq, r3(view), r3(i.fwd), r3(i.right), r4(i.yaw), r4(i.pitch), (i.fire ? 1 : 0) | (i.jump ? 2 : 0) | (i.reload ? 4 : 0), i.weapon,
  ])]);

/** Rounds an input exactly as the wire does, so prediction runs on the same numbers as the host. */
export const quantizeInput = (i: PlayerInput): PlayerInput => ({ ...i, fwd: r3(i.fwd), right: r3(i.right), yaw: r4(i.yaw), pitch: r4(i.pitch) });

const flags = (p: PlayerState): number => (p.grounded ? 1 : 0) | (p.alive ? 2 : 0) | (p.present ? 4 : 0);
const packSelf = (p: PlayerState): number[] => [
  r4(p.x), r4(p.y), r4(p.z), r4(p.vx), r4(p.vy), r4(p.vz), r4(p.yaw), r4(p.pitch), flags(p),
  p.hp, p.weapon, ...p.mag, ...p.reserve, p.cooldown, p.reload, p.respawn, p.protect, p.kills, p.deaths,
];

const packOther = (p: PlayerState): number[] => (p.present ? [
  r3(p.x), r3(p.y), r3(p.z), r2(p.vx), r2(p.vy), r2(p.vz), r3(p.yaw), r3(p.pitch), flags(p), p.weapon, p.reload, p.protect, p.kills, p.deaths,
] : []);

/** Prepares one tick for sending. Everything that is the same for every receiver is turned into text only once. */
export function encodeSnapshots(w: World, paused: boolean): (slot: Slot, ack: number, echo: number) => string {
  const { rules } = w;
  const match = JSON.stringify([paused ? 1 : 0, PHASES.indexOf(w.phase), w.phaseTicks, w.winner, rules.teams ? 1 : 0, rules.limit, w.team, w.scores]).slice(1, -1);
  const others = w.players.map((p) => JSON.stringify(packOther(p)));
  const rest = JSON.stringify([w.projectiles.map((q) => [q.id, q.owner, r3(q.x), r3(q.y), r3(q.z), r3(q.vx), r3(q.vy), r3(q.vz)]), w.pickups, w.map]).slice(1, -1);
  return (slot, ack, echo) =>
    `[${w.tick},${ack},${echo},${match},[${others.map((o, i) => (i === slot ? JSON.stringify(packSelf(w.players[i]!)) : o)).join()}],${rest}]`;
}

const roundVec = (v: Vec3): Vec3 => [r2(v[0]), r2(v[1]), r2(v[2])];
export const encodeMessage = (m: Message): string =>
  JSON.stringify(m.t === 'roster' ? { t: m.t, seats: m.seats.map((s) => [KINDS.indexOf(s.kind), s.name]) } : m.t !== 'events' ? m : {
    t: m.t,
    ev: m.ev.map((e) => (e.k === 'shot' ? { ...e, o: roundVec(e.o), ends: e.ends.map(roundVec) } : e.k === 'boom' ? { ...e, at: roundVec(e.at) } : e)),
  });

// --- validation: everything below treats its argument as hostile ------------------------------

class Bad extends Error {}
const bad = (): never => { throw new Bad('invalid message'); };
const num = (v: unknown, lo: number, hi: number): number => (typeof v === 'number' && v >= lo && v <= hi ? v : bad());
const int = (v: unknown, lo: number, hi: number): number => (Number.isInteger(v) ? num(v, lo, hi) : bad());
const arr = (v: unknown, min: number, max: number): unknown[] => (Array.isArray(v) && v.length >= min && v.length <= max ? (v as unknown[]) : bad());
const slot = (v: unknown): Slot => int(v, 0, MAX_PLAYERS - 1);
const weapon = (v: unknown): WeaponId => (v === 0 || v === 1 || v === 2 ? v : bad());
const MAX_PICKUPS = 64;
const HUGE = 2 ** 40;
const coord = (v: unknown): number => num(v, -200, 200);
const vec = (v: unknown): Vec3 => { const a = arr(v, 3, 3); return [coord(a[0]), coord(a[1]), coord(a[2])]; };

function parse<T>(data: unknown, limit: number, read: (v: unknown) => T): T | null {
  if (typeof data !== 'string' || data.length > limit) return null;
  try {
    return read(JSON.parse(data));
  } catch {
    return null;
  }
}

export const decodeInputs = (data: unknown): InputPacket | null => parse(data, MAX_STATE_CHARS, (v) => {
  const a = arr(v, 1, 17);
  return {
    ts: num(a[0], 0, HUGE * 8),
    inputs: a.slice(1).map((x) => {
      const i = arr(x, 8, 8);
      const bits = int(i[6], 0, 7);
      return {
        seq: int(i[0], 1, HUGE), view: num(i[1], -HUGE, HUGE),
        input: {
          fwd: num(i[2], -1, 1), right: num(i[3], -1, 1), yaw: num(i[4], -7, 7), pitch: num(i[5], -2, 2),
          fire: (bits & 1) !== 0, jump: (bits & 2) !== 0, reload: (bits & 4) !== 0, weapon: weapon(i[7]),
        },
      };
    }),
  };
});

const readPlayer = (v: unknown): PlayerState => {
  const a = arr(v, 0, 23);
  if (a.length === 0) return { ...newPlayer(), present: false };
  const bits = int(a[8], 4, 7);
  const ticks = (i: number): number => int(a[i], -1, 100000);
  const base = {
    ...newPlayer(), x: coord(a[0]), y: coord(a[1]), z: coord(a[2]), vx: coord(a[3]), vy: coord(a[4]), vz: coord(a[5]),
    yaw: num(a[6], -7, 7), pitch: num(a[7], -2, 2), grounded: (bits & 1) !== 0, alive: (bits & 2) !== 0,
  };
  if (a.length === 14)
    return { ...base, hp: base.alive ? MAX_HP : 0, weapon: weapon(a[9]), reload: ticks(10), protect: ticks(11), kills: int(a[12], 0, 9999), deaths: int(a[13], 0, 9999) };
  if (a.length !== 23) return bad();
  const ammo = (i: number): number => int(a[i], 0, 999);
  return {
    ...base, hp: num(a[9], 0, MAX_HP), weapon: weapon(a[10]), mag: [ammo(11), ammo(12), ammo(13)], reserve: [ammo(14), ammo(15), ammo(16)],
    cooldown: ticks(17), reload: ticks(18), respawn: ticks(19), protect: ticks(20), kills: int(a[21], 0, 9999), deaths: int(a[22], 0, 9999),
  };
};

export const decodeSnapshot = (data: unknown): Snapshot | null => parse(data, MAX_STATE_CHARS, (v) => {
  const a = arr(v, 15, 15);
  const players = arr(a[11], 1, MAX_PLAYERS).map(readPlayer);
  const size = players.length;
  const teams = int(a[7], 0, 1) === 1;
  const sides = teams ? 2 : size;
  return {
    tick: int(a[0], 0, HUGE), ack: int(a[1], 0, HUGE), echo: num(a[2], 0, HUGE * 8), paused: int(a[3], 0, 1) === 1,
    phase: PHASES[int(a[4], 0, PHASES.length - 1)]!, phaseTicks: int(a[5], 0, 100000), winner: int(a[6], -1, sides - 1),
    rules: { size, teams, limit: int(a[8], 1, 1000) },
    team: arr(a[9], size, size).map((n) => int(n, 0, sides - 1)), scores: arr(a[10], sides, sides).map((n) => int(n, 0, 1000)),
    players,
    projectiles: arr(a[12], 0, 64).map((x) => {
      const q = arr(x, 8, 8);
      return { id: int(q[0], 0, HUGE), owner: slot(q[1]), x: coord(q[2]), y: coord(q[3]), z: coord(q[4]), vx: coord(q[5]), vy: coord(q[6]), vz: coord(q[7]), ttl: 1 };
    }),
    pickups: arr(a[13], 0, MAX_PICKUPS).map((n) => int(n, 0, 100000)),
    map: int(a[14], 0, MAX_MAP),
  };
});

const readEvent = (v: unknown): SimEvent => {
  if (typeof v !== 'object' || v === null) return bad();
  const e = v as Record<string, unknown>;
  switch (e['k']) {
    case 'start': return { k: 'start' };
    case 'shot': return { k: 'shot', p: slot(e['p']), w: weapon(e['w']), o: vec(e['o']), ends: arr(e['ends'], 0, 16).map(vec) };
    case 'hit': return { k: 'hit', p: slot(e['p']), t: slot(e['t']), d: num(e['d'], 0, 1000), x: coord(e['x']), z: coord(e['z']) };
    case 'kill': return { k: 'kill', p: slot(e['p']), t: slot(e['t']), w: weapon(e['w']) };
    case 'spawn': return { k: 'spawn', p: slot(e['p']), yaw: num(e['yaw'], -7, 7) };
    case 'pickup': return { k: 'pickup', p: slot(e['p']), i: int(e['i'], 0, MAX_PICKUPS - 1) };
    case 'boom': return { k: 'boom', at: vec(e['at']), id: int(e['id'], 0, HUGE) };
    case 'end': return { k: 'end', winner: slot(e['winner']) };
    default: return bad();
  }
};

const name = (v: unknown): string => (typeof v === 'string' && v.length <= MAX_NAME * 4 ? cleanName(v) : bad());
const readSeat = (v: unknown): Seat => { const a = arr(v, 2, 2); return { kind: KINDS[int(a[0], 0, KINDS.length - 1)]!, name: name(a[1]) }; };
const token = (v: unknown): string => (typeof v === 'string' && /^[a-z0-9]{0,32}$/.test(v) ? v : bad());

const friendCode = (v: unknown): string => (typeof v === 'string' && validFriendCode(v) ? v : bad());

export const decodeMessage = (data: unknown): Message | null => parse(data, MAX_EVENT_CHARS, (v): Message => {
  if (typeof v !== 'object' || v === null) return bad();
  const m = v as Record<string, unknown>;
  switch (m['t']) {
    case 'hello': return { t: 'hello', v: int(m['v'], 0, 1e6), token: token(m['token']), name: name(m['name']) };
    case 'welcome': return { t: 'welcome', token: token(m['token']), slot: slot(m['slot']) };
    case 'roster': return { t: 'roster', seats: arr(m['seats'], 1, MAX_PLAYERS).map(readSeat) };
    case 'reject': return { t: 'reject', reason: m['reason'] === 'full' || m['reason'] === 'version' ? m['reason'] : bad() };
    case 'events': return { t: 'events', ev: arr(m['ev'], 0, MAX_EVENTS).map(readEvent) };
    case 'pair': return { t: 'pair', id: friendCode(m['id']), code: m['code'] === '' ? '' : friendCode(m['code']) };
    case 'team': case 'rematch': case 'away': case 'back': case 'bye': return { t: m['t'] };
    default: return bad();
  }
});
