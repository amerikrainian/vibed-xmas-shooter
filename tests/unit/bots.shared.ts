import { expect } from 'vitest';
import { ARENA, blocked } from '../../src/sim/arena';
import { Bot, type Difficulty } from '../../src/sim/bot';
import { SCORE_LIMIT, secs } from '../../src/sim/constants';
import { createWorld, stepWorld } from '../../src/sim/world';

export interface Result { ticks: number; winner: number; hash: number; kills: [number, number]; longestStill: number }

/** Plays one full bot match and checks every invariant on every tick. */
export function playMatch(seed: number, a: Difficulty, b: Difficulty, maxTicks = secs(900)): Result {
  const w = createWorld(seed);
  const bots = [new Bot(0, a, seed * 31 + 1), new Bot(1, b, seed * 17 + 2)] as const;
  const still = [0, 1].map(() => ({ x: 0, z: 0, ticks: 0 }));
  let longestStill = 0;
  let hash = 0;
  while (w.phase !== 'over' && w.tick < maxTicks) {
    stepWorld(w, [bots[0].think(w), bots[1].think(w)]);
    w.players.forEach((p, i) => {
      const where = `seed ${seed} tick ${w.tick} slot ${i} at ${p.x},${p.y},${p.z}`;
      const sum = p.x + p.y + p.z + p.vx + p.vy + p.vz + p.yaw + p.pitch + p.hp;
      if (!Number.isFinite(sum)) expect.fail(`NaN: ${where}`);
      if (Math.abs(p.x) > ARENA.hx || Math.abs(p.z) > ARENA.hz || p.y < 0 || p.y > 12) expect.fail(`outside: ${where}`);
      if (blocked(ARENA, p.x, p.y, p.z)) expect.fail(`inside a solid: ${where}`);
      const s = still[i]!;
      if (!p.alive || w.phase !== 'playing' || Math.hypot(p.x - s.x, p.z - s.z) > 1) Object.assign(s, { x: p.x, z: p.z, ticks: 0 });
      else longestStill = Math.max(longestStill, ++s.ticks);
      hash = (Math.imul(hash, 31) + Math.round((p.x + p.z * 3 + p.y * 7) * 1e6)) | 0;
    });
  }
  const kills: [number, number] = [w.players[0].kills, w.players[1].kills];
  if (w.phase !== 'over') expect.fail(`seed ${seed} did not finish: ${kills}`);
  expect(Math.max(...kills)).toBe(SCORE_LIMIT);
  return { ticks: w.tick, winner: w.winner, hash, kills, longestStill };
}
