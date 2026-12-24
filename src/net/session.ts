import type { Phase, PlayerInput, PlayerState, SimEvent, Slot } from '../sim/types';

/** How long either side may be gone before the match ends. */
export const RECONNECT_MS = 15_000;
/** Silence longer than this counts as a lost connection. */
export const SILENCE_MS = 2_500;

export type EndReason = 'left' | 'timeout' | 'away' | 'full' | 'version';
export interface SessionStatus {
  /** local: bot match. waiting: room open, nobody joined yet. */
  link: 'local' | 'waiting' | 'connected' | 'reconnecting' | 'ended';
  /** Clock time at which a reconnecting match is given up. */
  deadline: number;
  end: EndReason | null;
  rtt: number;
  rematch: { self: boolean; foe: boolean };
}

export interface View {
  slot: Slot;
  /** Smoothed positions for drawing. */
  self: PlayerState;
  foe: PlayerState;
  projectiles: { id: number; owner: Slot; x: number; y: number; z: number; vx: number; vy: number; vz: number }[];
  pickups: readonly number[];
  phase: Phase;
  phaseTicks: number;
  winner: Slot | -1;
}

/** What the game loop needs, whether the match is against a bot, hosted here, or hosted by the peer. */
export interface Session {
  readonly status: SessionStatus;
  /** Call at 60 Hz. `now` is wall-clock milliseconds. */
  tick(input: PlayerInput, now: number): void;
  /** `alpha` is how far the display is between the last tick and the next. Null until there is something to show. */
  view(alpha: number): View | null;
  takeEvents(): SimEvent[];
  requestRematch(): void;
  setAway(away: boolean, now: number): void;
  dispose(): void;
}

export const newStatus = (link: SessionStatus['link']): SessionStatus => ({ link, deadline: 0, end: null, rtt: 0, rematch: { self: false, foe: false } });
