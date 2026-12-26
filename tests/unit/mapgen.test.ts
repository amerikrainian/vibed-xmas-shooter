import { describe, expect, it } from 'vitest';
import { blocked, canSee, rayArena, rayBox, type Arena } from '../../src/sim/arena';
import { Bot, HUMAN_BIAS } from '../../src/sim/bot';
import { rand } from '../../src/sim/math';
import { arenaFor, randomMap } from '../../src/sim/maps';
import { MAX_MAP, generate } from '../../src/sim/mapgen';
import { buildNav } from '../../src/sim/nav';
import type { Vec3 } from '../../src/sim/types';
import { createWorld, makeRules, stepWorld } from '../../src/sim/world';

const SIZES = [2, 3, 4, 5, 6, 7, 8];
const some = (size: number): Arena[] => Array.from({ length: 12 }, (_, i) => generate(1 + ((i * 83 + size * 7) % MAX_MAP), size));

describe.each(SIZES)('generated levels for %i', (size) => {
  const maps = some(size);
  it('connect every spawn, pickup and platform', () => {
    for (const a of maps) {
      const nav = buildNav(a);
      const from = nav.nearest(a.spawns[0]!.x, 0, a.spawns[0]!.z);
      expect(a.spawns.length).toBeGreaterThanOrEqual(size + 4);
      for (const s of [...a.spawns, ...a.pickups]) {
        expect(blocked(a, s.x, s.y, s.z)).toBe(false);
        const at = nav.nearest(s.x, s.y, s.z);
        expect(nav.nodes[at]).toMatchObject({ x: s.x, z: s.z });
        expect(nav.path(from, at).length).toBeGreaterThan(0);
        expect(nav.path(at, from).length).toBeGreaterThan(0);
      }
      for (const p of a.solids.filter((s) => s.kind === 'platform')) expect(nav.nodes.some((n) => n.links.length > 0 && n.y === p.y1 && n.x > p.x0 && n.x < p.x1 && n.z > p.z0 && n.z < p.z1)).toBe(true);
    }
  });
  it('have rooms, hallways, somewhere outside, and both kinds of doorway', () => {
    for (const a of maps) for (const kind of ['room', 'hall', 'yard'] as const) expect(a.rooms.some((q) => q.kind === kind)).toBe(true);
    const kinds = new Set(maps.flatMap((a) => a.solids.map((s) => s.kind)));
    expect(kinds.has('doorway') && kinds.has('archway')).toBe(true);
  });
});

it('levels grow with the number of players, differ from each other, and are the same every time', () => {
  const area = SIZES.map((n) => { const a = generate(5, n); return a.hx * a.hz; });
  expect([...area].sort((a, b) => a - b)).toEqual(area);
  expect(area.at(-1)! / area[0]!).toBeGreaterThan(2);
  expect(generate(9, 6)).toEqual(generate(9, 6));
  expect(new Set(some(8).map((a) => JSON.stringify(a.rooms))).size).toBe(12);
  const r = { rng: 1 };
  const picks = Array.from({ length: 400 }, () => randomMap(r, 2));
  expect(picks.filter((m) => m === 0).length).toBeGreaterThan(150);
  expect(Array.from({ length: 400 }, () => randomMap(r, 3)).includes(0)).toBe(false);
  expect(Math.max(...picks)).toBeLessThanOrEqual(MAX_MAP);
});

it('casts rays through the cell index exactly as through every solid', () => {
  const r = { rng: 5 };
  for (const a of [arenaFor(0, 2), generate(3, 8), generate(4, 4)])
    for (let i = 0; i < 4000; i++) {
      const o: Vec3 = [(rand(r) * 2 - 1) * a.hx, rand(r) * 4, (rand(r) * 2 - 1) * a.hz];
      const d: Vec3 = i % 10 === 0 ? [i % 20 === 0 ? 1 : 0, 0, i % 20 === 0 ? 0 : -1] : [rand(r) * 2 - 1, rand(r) - 0.5, rand(r) * 2 - 1];
      const len = Math.hypot(...d);
      const u: Vec3 = [d[0] / len, d[1] / len, d[2] / len];
      const t = rayArena(a, o, u);
      const all = Math.min(...a.solids.map((s) => rayBox(o, u, s)));
      expect(t).toBeLessThanOrEqual(all);
      if (all < rayArena({ ...a, cells: a.cells.map(() => []) }, o, u)) expect(t).toBe(all);
    }
});

it('bots hunt people about 70% of the time, and reach them through the building', () => {
  let people = 0;
  let all = 0;
  let met = 0;
  for (let seed = 1; seed <= 6; seed++) {
    const w = createWorld(seed, { ...makeRules(8), limit: 1000 }, seed * 50);
    w.human = w.players.map((_, i) => i === 0);
    const bots = w.players.map((_, i) => new Bot(i, 'medium', seed * 100 + i));
    const seen = new Set<number>();
    for (let t = 0; t < 60 * 120; t++) {
      const inputs = bots.map((b) => b.think(w));
      // The person stands still and cannot be hurt, so that hunting them never stops for a respawn.
      inputs[0] = { ...inputs[0]!, fwd: 0, right: 0, fire: false, jump: false };
      w.players[0]!.protect = 60;
      stepWorld(w, inputs);
      const me = w.players[0]!;
      bots.forEach((b, i) => {
        if (i === 0 || b.hunting < 0) return;
        all++;
        if (b.hunting === 0) people++;
        const p = w.players[i]!;
        if (p.alive && Math.hypot(p.x - me.x, p.z - me.z) < 14 && canSee(w.arena, [p.x, p.y + 1.6, p.z], [me.x, me.y + 1.1, me.z])) seen.add(i);
      });
    }
    met += seen.size;
  }
  expect(people / all).toBeGreaterThan(HUMAN_BIAS - 0.08);
  expect(people / all).toBeLessThan(HUMAN_BIAS + 0.08);
  expect(met / 42).toBeGreaterThan(0.9);
});
