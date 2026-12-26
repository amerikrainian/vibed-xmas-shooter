import { describe, expect, it } from 'vitest';
import { secs } from '../../src/sim/constants';
import { makeRules } from '../../src/sim/world';
import { playMatch } from './bots.shared';

const LEVELS = ['easy', 'medium', 'hard'] as const;
describe.each([3, 4, 5, 8])('%i bots', (size) => {
  it.each([false, true])('finish with nobody stuck, outside, or shooting teammates (teams: %s)', (teams) => {
    for (let seed = 1; seed <= 4; seed++) expect(playMatch(seed, LEVELS, makeRules(size, teams), seed * 111 + size).longestStill, `seed ${seed}`).toBeLessThan(secs(6));
  });
});
it('stays deterministic with eight', () => {
  expect(playMatch(5, LEVELS, makeRules(8, true), 42)).toEqual(playMatch(5, LEVELS, makeRules(8, true), 42));
});
