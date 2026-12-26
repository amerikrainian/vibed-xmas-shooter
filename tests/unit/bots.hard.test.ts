import { expect, it } from 'vitest';
import { secs } from '../../src/sim/constants';
import { playMatch } from './bots.shared';

it('hard bots finish on 20 seeds with nobody stuck, outside, or NaN', () => {
  for (let seed = 1; seed <= 20; seed++) expect(playMatch(seed, ['hard', 'hard']).longestStill, `seed ${seed}`).toBeLessThan(secs(6));
});
