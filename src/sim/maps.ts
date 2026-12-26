import { ARENA, type Arena } from './arena';
import { rand } from './math';
import { MAX_MAP, generate } from './mapgen';

const recent = new Map<string, Arena>();

/** The level for a map number: 0 is the hand-made arena, the rest are generated to suit the number of players. */
export function arenaFor(map: number, size: number): Arena {
  if (map === 0) return ARENA;
  const key = `${map}/${size}`;
  let a = recent.get(key);
  if (!a) {
    a = generate(map, size);
    recent.set(key, a);
    if (recent.size > 4) recent.delete(recent.keys().next().value!);
  }
  return a;
}

/** The hand-made arena is made for two, so it takes turns with buildings there and is too crowded for more. */
export const randomMap = (r: { rng: number }, size: number): number => (size <= 2 && rand(r) < 0.5 ? 0 : 1 + Math.floor(rand(r) * MAX_MAP));
