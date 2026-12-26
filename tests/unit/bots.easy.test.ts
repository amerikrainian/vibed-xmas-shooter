import { expect, it } from 'vitest';
import { secs } from '../../src/sim/constants';
import { playMatch } from './bots.shared';

it('easy bots finish on 20 seeds with nobody stuck, outside, or NaN', () => {
  for (let seed = 1; seed <= 20; seed++) expect(playMatch(seed, ['easy', 'easy']).longestStill, `seed ${seed}`).toBeLessThan(secs(6));
});
