import { expect, it } from 'vitest';
import { playMatch } from './bots.shared';

it('is deterministic for a seed', () => {
  expect(playMatch(99, ['medium', 'hard'])).toEqual(playMatch(99, ['medium', 'hard']));
});
it('harder bots win', () => {
  let hard = 0;
  for (let s = 1; s <= 12; s++) hard += playMatch(s, ['easy', 'hard']).winner;
  expect(hard).toBeGreaterThanOrEqual(10);
});
