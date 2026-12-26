import type { Difficulty } from './sim/bot';
import { MAX_PLAYERS } from './sim/constants';
import { cleanName } from './net/session';

export type Quality = 'low' | 'medium' | 'high';
export interface Settings {
  mouse: number;
  touch: number;
  invertY: boolean;
  fov: number;
  volume: number;
  aimAssist: number;
  quality: Quality;
  autoQuality: boolean;
  difficulty: Difficulty;
  fillBot: boolean;
  /** Everyone in a match, counting bots and yourself. */
  players: number;
  teams: boolean;
  name: string;
}
const KEY = 'arena-settings-v1';
const coarse = (): boolean => matchMedia('(pointer: coarse)').matches;
const defaults = (): Settings => ({
  mouse: 1, touch: 1, invertY: false, fov: 80, volume: 0.7, aimAssist: 0.5, quality: coarse() ? 'medium' : 'high', autoQuality: true, difficulty: 'medium', fillBot: false,
  players: 2, teams: false, name: '',
});
export const RANGES = { mouse: [0.2, 3, 0.05], touch: [0.2, 3, 0.05], fov: [60, 110, 1], volume: [0, 1, 0.05], aimAssist: [0, 1, 0.05] } as const;

export function loadSettings(): Settings {
  const s = defaults();
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    for (const k of Object.keys(RANGES) as (keyof typeof RANGES)[]) {
      const v = raw[k];
      if (typeof v === 'number' && Number.isFinite(v)) s[k] = Math.min(RANGES[k][1], Math.max(RANGES[k][0], v));
    }
    for (const k of ['invertY', 'autoQuality', 'fillBot', 'teams'] as const) if (typeof raw[k] === 'boolean') s[k] = raw[k];
    const n = raw['players'];
    if (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_PLAYERS) s.players = n;
    if (typeof raw['name'] === 'string') s.name = cleanName(raw['name']);
    const q = raw['quality'];
    if (q === 'low' || q === 'medium' || q === 'high') s.quality = q;
    const d = raw['difficulty'];
    if (d === 'easy' || d === 'medium' || d === 'hard') s.difficulty = d;
  } catch { /* private mode or damaged data: defaults are fine */ }
  return s;
}
export function saveSettings(s: Settings): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* not worth interrupting play for */ }
}
