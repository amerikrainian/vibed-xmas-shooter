import { expect } from 'vitest';
import { blocked } from '../../src/sim/arena';
import { Bot, type Difficulty } from '../../src/sim/bot';
import { secs } from '../../src/sim/constants';
import type { Rules } from '../../src/sim/types';
import { createWorld, hostile, makeRules, stepWorld } from '../../src/sim/world';

export interface Result { ticks: number; winner: number; hash: number; scores: number[]; longestStill: number }

/** Plays one full bot match and checks every invariant on every tick. Levels repeat over the slots. */
export function playMatch(seed: number, levels: readonly Difficulty[], rules: Rules = makeRules(2), map = 0, maxTicks = secs(900)): Result {
  const w = createWorld(seed, rules, map);
  const bots = w.players.map((_, i) => new Bot(i, levels[i % levels.length]!, seed * (31 - 14 * i) + i + 1));
  const still = bots.map(() => ({ x: 0, z: 0, ticks: 0 }));
  let longestStill = 0;
  let hash = 0;
  while (w.phase !== 'over' && w.tick < maxTicks) {
    for (const e of stepWorld(w, bots.map((b) => b.think(w))))
      if (e.k === 'hit' && e.p !== e.t && !hostile(w, e.p, e.t)) expect.fail(`seed ${seed} tick ${w.tick}: ${e.p} hurt teammate ${e.t}`);
    w.players.forEach((p, i) => {
      const where = `seed ${seed} tick ${w.tick} slot ${i} at ${p.x},${p.y},${p.z}`;
      const sum = p.x + p.y + p.z + p.vx + p.vy + p.vz + p.yaw + p.pitch + p.hp;
      if (!Number.isFinite(sum)) expect.fail(`NaN: ${where}`);
      if (Math.abs(p.x) > w.arena.hx || Math.abs(p.z) > w.arena.hz || p.y < 0 || p.y > 12) expect.fail(`outside: ${where}`);
      if (blocked(w.arena, p.x, p.y, p.z)) expect.fail(`inside a solid: ${where}`);
      const s = still[i]!;
      if (!p.alive || w.phase !== 'playing' || Math.hypot(p.x - s.x, p.z - s.z) > 1) Object.assign(s, { x: p.x, z: p.z, ticks: 0 });
      else longestStill = Math.max(longestStill, ++s.ticks);
      hash = (Math.imul(hash, 31) + Math.round((p.x + p.z * 3 + p.y * 7) * 1e6)) | 0;
    });
  }
  if (w.phase !== 'over') expect.fail(`seed ${seed} did not finish: ${w.scores}`);
  expect(Math.max(...w.scores)).toBe(rules.limit);
  expect(w.scores[w.winner]).toBe(rules.limit);
  return { ticks: w.tick, winner: w.winner, hash, scores: w.scores, longestStill };
}
