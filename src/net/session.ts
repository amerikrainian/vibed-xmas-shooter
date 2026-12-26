import type { Arena } from '../sim/arena';
import type { Phase, PlayerInput, PlayerState, Rules, SimEvent, Slot, Team } from '../sim/types';

/** How long a player may be gone before their place is given up. */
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
  /** Who has asked for a rematch: us, and anybody else. */
  rematch: { self: boolean; others: boolean };
}

/** Who holds a slot. An absent human keeps it for RECONNECT_MS. */
export interface Seat { kind: 'human' | 'absent' | 'bot' | 'empty'; name: string }
export const MAX_NAME = 16;
/** Names come from other people: no control or direction-changing characters, and a fixed length. */
export const cleanName = (s: string): string => [...s.replace(/\p{C}/gu, '').replace(/\s+/g, ' ').trim()].slice(0, MAX_NAME).join('').trim();
/** What each slot's character looks like, in the order of `LOOKS` in the renderer. */
export const LOOK_NAMES = ['Soldier', 'Builder', 'Alien', 'Knight', 'Lumberjack', 'Officer', 'Skater', 'Agent'] as const;
/** What to call a slot. Duels keep the plain words; in larger matches everyone unnamed goes by their character. */
export function nameOf(roster: readonly Seat[], slot: Slot): string {
  const s = roster[slot];
  if (s?.name) return s.name;
  if (roster.length > 2) return LOOK_NAMES[slot] ?? 'Player';
  return s?.kind === 'bot' ? 'Bot' : 'Opponent';
}

export interface View {
  slot: Slot;
  /** Smoothed positions for drawing. */
  self: PlayerState;
  /** Everyone by slot, including ourselves and empty slots. */
  players: PlayerState[];
  team: readonly Team[];
  scores: readonly number[];
  rules: Rules;
  map: number;
  arena: Arena;
  projectiles: { id: number; owner: Slot; x: number; y: number; z: number; vx: number; vy: number; vz: number }[];
  pickups: readonly number[];
  phase: Phase;
  phaseTicks: number;
  winner: Team | -1;
}

/** What the game loop needs, whether the match is against a bot, hosted here, or hosted by the peer. */
export interface Session {
  readonly status: SessionStatus;
  /** Replaced, never changed in place, whenever somebody comes or goes. */
  readonly roster: readonly Seat[];
  /** Call at 60 Hz. `now` is wall-clock milliseconds. */
  tick(input: PlayerInput, now: number): void;
  /** `alpha` is how far the display is between the last tick and the next. Null until there is something to show. */
  view(alpha: number): View | null;
  takeEvents(): SimEvent[];
  requestRematch(): void;
  /** Trades places with a bot or an empty slot on the other team, if there is one. */
  switchTeam(): void;
  setAway(away: boolean, now: number): void;
  dispose(): void;
}

/** Lets the two players of a duel find each other again without a code. */
export interface Pairing {
  /** This device's own name for itself, the same in every match. */
  id: string;
  /** The code of the room to meet in next time. Only the host is asked. */
  makeCode(): string;
  keep(id: string, code: string, name: string): void;
}

export const newStatus = (link: SessionStatus['link']): SessionStatus => ({ link, deadline: 0, end: null, rtt: 0, rematch: { self: false, others: false } });
