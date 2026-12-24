import type { WeaponId } from './constants';

/** The only way anything (human, remote peer, bot) drives a player. */
export interface PlayerInput {
  /** Strafe-plane stick, each in [-1, 1]. */
  fwd: number;
  right: number;
  /** Absolute view angles. Yaw 0 looks down -Z; positive yaw turns left; positive pitch looks up. */
  yaw: number;
  pitch: number;
  fire: boolean;
  jump: boolean;
  reload: boolean;
  /** Desired weapon (absolute, so a lost packet cannot skip a switch). */
  weapon: WeaponId;
}

export interface PlayerState {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number; pitch: number;
  grounded: boolean;
  alive: boolean;
  hp: number;
  weapon: WeaponId;
  mag: [number, number, number];
  reserve: [number, number, number];
  cooldown: number;
  reload: number;
  respawn: number;
  protect: number;
  kills: number;
  deaths: number;
}

export interface Projectile {
  id: number;
  owner: Slot;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  ttl: number;
}

export type Slot = 0 | 1;
export type Phase = 'countdown' | 'playing' | 'over';
export type Vec3 = [number, number, number];

export type SimEvent =
  | { k: 'start' }
  | { k: 'shot'; p: Slot; w: WeaponId; o: Vec3; ends: Vec3[] }
  | { k: 'hit'; p: Slot; t: Slot; d: number; x: number; z: number }
  | { k: 'kill'; p: Slot; t: Slot; w: WeaponId }
  | { k: 'spawn'; p: Slot; yaw: number }
  | { k: 'pickup'; p: Slot; i: number }
  | { k: 'boom'; at: Vec3; id: number }
  | { k: 'end'; winner: Slot };

export interface World {
  tick: number;
  rng: number;
  phase: Phase;
  phaseTicks: number;
  winner: Slot | -1;
  players: [PlayerState, PlayerState];
  projectiles: Projectile[];
  /** Ticks until each arena pickup is available again; 0 means available. */
  pickups: number[];
  nextId: number;
  /** Positions of recent ticks, indexed by tick % HISTORY, for lag compensation. */
  history: { tick: number; pos: [Vec3, Vec3] }[];
}
