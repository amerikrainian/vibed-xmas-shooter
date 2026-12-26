import { describe, expect, it } from 'vitest';
import { ARENA, blocked, canSee, overlaps, rayBox } from '../../src/sim/arena';
import { JUMP_SPEED, GRAVITY, MAX_HP, MAX_REWIND, MAX_SPEED, SCORE_LIMIT, WEAPONS, type WeaponId } from '../../src/sim/constants';
import { anglesTo } from '../../src/sim/math';
import { navFor } from '../../src/sim/nav';
import { neutralInput, placePlayer } from '../../src/sim/player';
import type { PlayerInput, SimEvent, World } from '../../src/sim/types';
import { clearSlot, createWorld, fillSlot, makeRules, rewound, stepWorld, swapTeams } from '../../src/sim/world';

const idle = (w: World, s: number): PlayerInput => neutralInput(w.players[s]!.yaw, w.players[s]!.pitch, w.players[s]!.weapon);
const run = (w: World, n: number, f?: Partial<PlayerInput>, g?: Partial<PlayerInput>): SimEvent[] => {
  const ev: SimEvent[] = [];
  for (let i = 0; i < n; i++) ev.push(...stepWorld(w, [{ ...idle(w, 0), ...f }, { ...idle(w, 1), ...g }]));
  return ev;
};
/** A playing world with both players on open ground, slot 0 looking straight at slot 1. */
const duel = (dist = 6): World => {
  const w = createWorld(7);
  w.phase = 'playing';
  placePlayer(w.players[0]!, -6, 0, -11, 0);
  placePlayer(w.players[1]!, -6 + dist, 0, -11, 0);
  w.players[0]!.protect = w.players[1]!.protect = 0;
  const a = anglesTo(dist, 1 - 1.6, 0);
  Object.assign(w.players[0]!, a);
  return w;
};

describe('arena', () => {
  it('is symmetric under a half turn', () => {
    const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;
    for (const s of ARENA.solids)
      expect(ARENA.solids.some((t) => t.kind === s.kind && near(t.x0, -s.x1) && near(t.z0, -s.z1) && near(t.x1, -s.x0) && near(t.z1, -s.z0) && near(t.y0, s.y0) && near(t.y1, s.y1))).toBe(true);
    for (const list of [ARENA.pickups, ARENA.spawns])
      for (const p of list) expect(list.some((q) => near(q.x, -p.x) && near(q.z, -p.z) && near(q.y, p.y))).toBe(true);
  });
  it('keeps spawns and pickups clear, supported and mutually reachable', () => {
    const nav = navFor(ARENA);
    const spots = [...ARENA.spawns, ...ARENA.pickups];
    for (const s of spots) {
      expect(blocked(ARENA, s.x, s.y, s.z)).toBe(false);
      for (const t of spots) expect(nav.path(nav.nearest(s.x, s.y, s.z), nav.nearest(t.x, t.y, t.z)).length, `${s.x},${s.z} to ${t.x},${t.z}`).toBeGreaterThan(0);
    }
    expect(new Set(ARENA.spawns.map((s) => s.y)).size).toBe(2);
  });
  it('finds the same nearest navigation point as a full search', () => {
    const nav = navFor(ARENA);
    let n = 1;
    const next = (): number => { n = (n * 16807) % 2147483647; return n / 2147483647; };
    for (let i = 0; i < 3000; i++) {
      const [x, y, z] = [next() * 44 - 22, next() * 6, next() * 32 - 16];
      let best = 0;
      let bd = Infinity;
      nav.nodes.forEach((q, id) => { const d = (q.x - x) ** 2 + (q.z - z) ** 2 + ((q.y - y) * 3) ** 2; if (q.links.length > 0 && d < bd) { bd = d; best = id; } });
      expect(nav.nearest(x, y, z)).toBe(best);
    }
  });
  it('casts rays', () => {
    const b = { x0: 1, x1: 2, y0: 0, y1: 1, z0: -1, z1: 1 };
    expect(rayBox([0, 0.5, 0], [1, 0, 0], b)).toBeCloseTo(1);
    expect(rayBox([0, 0.5, 0], [-1, 0, 0], b)).toBe(Infinity);
    expect(canSee(ARENA, [0, 1, 12], [0, 1, -12])).toBe(false);
  });
});

describe('movement', () => {
  it('reaches but does not exceed top speed, including diagonally', () => {
    const w = duel();
    placePlayer(w.players[0]!, -10, 0, -13, 0);
    run(w, 40, { fwd: 0, right: 1, yaw: 0 });
    expect(Math.hypot(w.players[0]!.vx, w.players[0]!.vz)).toBeCloseTo(MAX_SPEED, 3);
    run(w, 20, { fwd: 1, right: 1, yaw: 0 });
    expect(Math.hypot(w.players[0]!.vx, w.players[0]!.vz)).toBeLessThanOrEqual(MAX_SPEED + 1e-6);
  });
  it('jumps to the expected height and lands', () => {
    const w = duel();
    let top = 0;
    for (let i = 0; i < 70; i++) { run(w, 1, { jump: i === 0 }); top = Math.max(top, w.players[0]!.y); }
    expect(top).toBeCloseTo(JUMP_SPEED ** 2 / (2 * GRAVITY), 0);
    expect(w.players[0]!).toMatchObject({ y: 0, grounded: true });
  });
  it('climbs the stairs to the upper level and walks back down without leaving the ground', () => {
    const w = duel();
    placePlayer(w.players[0]!, 0, 0, 11, 0);
    run(w, 90, { fwd: 1, yaw: 0 });
    expect(w.players[0]!.y).toBe(3);
    placePlayer(w.players[0]!, 0, 3, 3, Math.PI);
    for (let i = 0; i < 70; i++) { run(w, 1, { fwd: 1, yaw: Math.PI }); expect(w.players[0]!.grounded).toBe(true); }
    expect(w.players[0]!.y).toBe(0);
  });
  it('is stopped by walls and the arena boundary from every direction', () => {
    for (let a = 0; a < 32; a++) {
      const w = duel();
      placePlayer(w.players[0]!, -7, 0, 11, 0);
      for (let i = 0; i < 300; i++) {
        run(w, 1, { fwd: 1, yaw: (a / 32) * Math.PI * 2, jump: a % 2 === 0 });
        const p = w.players[0]!;
        expect(blocked(ARENA, p.x, p.y, p.z)).toBe(false);
        expect(Math.abs(p.x)).toBeLessThanOrEqual(ARENA.hx - 0.4);
        expect(Math.abs(p.z)).toBeLessThanOrEqual(ARENA.hz - 0.4);
      }
    }
  });
  it('survives hostile numbers', () => {
    const w = duel();
    run(w, 5, { fwd: NaN, right: Infinity, yaw: NaN, pitch: -Infinity, weapon: 9 as WeaponId });
    expect(Object.values(w.players[0]!).flat().every((v) => typeof v === 'boolean' || Number.isFinite(v))).toBe(true);
  });
});

describe('weapons', () => {
  it('rifle hits, consumes ammo, respects fire rate and reloads', () => {
    const w = duel();
    const ev = run(w, 60, { fire: true });
    expect(ev.filter((e) => e.k === 'shot').length).toBe(10);
    expect(ev.filter((e) => e.k === 'hit').length).toBeGreaterThan(7);
    expect(w.players[0]!.mag[0]).toBe(WEAPONS[0].mag - 10);
    run(w, WEAPONS[0].reload + 1, {});
    run(w, 1, { reload: true });
    run(w, WEAPONS[0].reload + 1);
    expect(w.players[0]!.mag[0]).toBe(WEAPONS[0].mag);
    expect(w.players[0]!.reserve[0]).toBe(WEAPONS[0].reserveStart - 10);
  });
  it('shotgun is strong up close and weak at range', () => {
    const once = (d: number, seed: number): number => {
      const w = duel(d);
      w.rng = seed;
      run(w, 25, { weapon: 1 });
      return run(w, 1, { weapon: 1, fire: true }).reduce((s, e) => s + (e.k === 'hit' ? e.d : 0), 0);
    };
    const dmg = (d: number): number => [1, 2, 3, 4, 5, 6, 7, 8].reduce((s, seed) => s + once(d, seed), 0) / 8;
    expect(dmg(2)).toBeGreaterThan(70);
    expect(dmg(14)).toBeLessThan(40);
  });
  it('launcher travels slowly, splashes, and is blocked by cover', () => {
    const w = duel(9);
    run(w, 25, { weapon: 2 });
    const shot = run(w, 1, { weapon: 2, fire: true });
    expect(shot.some((e) => e.k === 'hit')).toBe(false);
    const ev = run(w, 60, { weapon: 2 });
    expect(ev.filter((e) => e.k === 'boom').length).toBe(1);
    expect(ev.find((e) => e.k === 'hit')).toMatchObject({ t: 1, d: 87 });

    const c = duel();
    placePlayer(c.players[0]!, -7, 0, -11, 0);
    placePlayer(c.players[1]!, -7, 0, -7.2, 0);
    c.players[1]!.protect = 0;
    run(c, 25, { weapon: 2, yaw: Math.PI, pitch: -0.3 });
    run(c, 60, { weapon: 2, yaw: Math.PI, pitch: -0.3 });
    expect(c.players[1]!.hp).toBe(MAX_HP);
  });
  it('cannot shoot through walls', () => {
    const w = duel();
    placePlayer(w.players[0]!, -10, 0, 12, 0);
    placePlayer(w.players[1]!, -10, 0, 4, 0);
    w.players[1]!.protect = 0;
    expect(run(w, 60, { fire: true, yaw: 0, pitch: -0.05 }).some((e) => e.k === 'hit')).toBe(false);
  });
});

describe('match rules', () => {
  it('kills, respawns with full health, and ends at the limit', () => {
    const w = duel();
    let kills = 0;
    let ended: SimEvent | undefined;
    for (let i = 0; i < 40 && !ended; i++) {
      w.players[1]!.hp = 1;
      w.players[1]!.protect = 0;
      const p = w.players[1]!;
      if (p.alive) {
        placePlayer(w.players[0]!, -6, 0, -11, 0);
        placePlayer(p, 0, 0, -11, 0);
        p.hp = 1;
      }
      const ev = run(w, 130, { fire: true, ...anglesTo(6, -0.6, 0) });
      kills += ev.filter((e) => e.k === 'kill').length;
      ended = ev.find((e) => e.k === 'end');
    }
    expect(kills).toBe(SCORE_LIMIT);
    expect(ended).toEqual({ k: 'end', winner: 0 });
    expect(w.phase).toBe('over');
  });
  it('gives pickups once and restores them later', () => {
    const w = duel();
    const spot = ARENA.pickups.findIndex((p) => p.kind === 'health');
    const at = ARENA.pickups[spot]!;
    placePlayer(w.players[0]!, at.x, at.y, at.z, 0);
    w.players[0]!.hp = 30;
    expect(run(w, 1).some((e) => e.k === 'pickup')).toBe(true);
    expect(w.players[0]!.hp).toBe(70);
    expect(run(w, 30).some((e) => e.k === 'pickup')).toBe(false);
    expect(run(w, 900).some((e) => e.k === 'pickup')).toBe(true);
  });
  it('bounds lag compensation', () => {
    const w = duel(6);
    run(w, 30, {}, { fwd: 1, yaw: -Math.PI / 2 });
    const past = rewound(w, 1, 1e9);
    expect(past).toEqual(rewound(w, 1, MAX_REWIND));
    expect(past[0]).toBeLessThan(w.players[1]!.x);
    expect(rewound(w, 1, NaN)[0]).toBe(w.players[1]!.x);
  });
});

describe('teams and larger matches', () => {
  /** Slot 0 aims along a row of slots 1, 2 and so on, three metres apart. */
  const row = (size: number, teams: boolean): World => {
    const w = createWorld(7, makeRules(size, teams));
    w.phase = 'playing';
    w.players.forEach((p, i) => { placePlayer(p, -8 + i * 3, 0, -11, 0); p.protect = 0; });
    return w;
  };
  const step = (w: World, f: Partial<PlayerInput>, n = 1): SimEvent[] => Array.from({ length: n }, () => stepWorld(w, w.players.map((_, i) => ({ ...idle(w, i), ...(i === 0 ? f : {}) })))).flat();
  const aim = anglesTo(3, -0.6, 0);

  it('puts players on alternating teams and scales the limit', () => {
    expect(createWorld(1, makeRules(5, true)).team).toEqual([0, 1, 0, 1, 0]);
    expect(createWorld(1, makeRules(3)).team).toEqual([0, 1, 2]);
    expect([makeRules(8, true).limit, makeRules(5, true).limit, makeRules(8).limit, makeRules(2).limit]).toEqual([40, 30, 20, 10]);
    expect(makeRules(2, true).teams).toBe(false);
  });
  it('starts everyone in a different place', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const { players } = createWorld(seed, makeRules(8, seed % 2 === 0));
      expect(new Set(players.map((p) => `${p.x},${p.y},${p.z}`)).size).toBe(8);
    }
  });
  it('stops a shot at the nearest enemy, and passes through teammates', () => {
    const everyone = row(3, false);
    const a = step(everyone, { fire: true, ...aim }, 30).filter((e) => e.k === 'hit');
    expect(a.length).toBeGreaterThan(2);
    expect(a.every((e) => e.t === 1)).toBe(true);
    const teams = row(4, true);
    teams.team = [0, 0, 1, 1];
    const b = step(teams, { fire: true, ...anglesTo(6, -0.6, 0) }, 30).filter((e) => e.k === 'hit');
    expect(b.length).toBeGreaterThan(2);
    expect(b.every((e) => e.t === 2)).toBe(true);
  });
  it('splash hurts enemies and the shooter but not teammates', () => {
    const w = row(3, true);
    w.team = [0, 0, 1];
    placePlayer(w.players[0]!, -6, 0, -11, 0);
    placePlayer(w.players[1]!, -5, 0, -11, 0);
    placePlayer(w.players[2]!, -7, 0, -11, 0);
    for (const p of w.players) p.protect = 0;
    step(w, { weapon: 2 }, 25);
    step(w, { weapon: 2, fire: true, pitch: -1.5 });
    const hurt = step(w, { weapon: 2 }, 20).filter((e) => e.k === 'hit').map((e) => e.t);
    expect(hurt.sort()).toEqual([0, 2]);
    expect(w.players[1]!.hp).toBe(MAX_HP);
  });
  it('a self-kill gives the other side a point, or costs one when there are several', () => {
    const blast = (w: World): void => { w.players[0]!.hp = 1; step(w, { weapon: 2 }, 25); step(w, { weapon: 2, fire: true, pitch: -1.5 }); step(w, { weapon: 2 }, 20); };
    const duelling = row(2, false);
    blast(duelling);
    expect(duelling.scores).toEqual([0, 1]);
    const many = row(3, false);
    many.scores = [2, 0, 0];
    blast(many);
    expect(many.scores).toEqual([1, 0, 0]);
    expect(many.players[0]!).toMatchObject({ alive: false, kills: 0 });
  });
  it('ignores empty slots, and lets players join and leave a running match', () => {
    const w = row(3, false);
    w.scores = [1, 4, 0];
    clearSlot(w, 1);
    expect(w.scores).toEqual([1, 0, 0]);
    step(w, { fire: true, ...aim }, 300);
    expect(w.players[1]!).toMatchObject({ present: false, alive: false });
    const ev: SimEvent[] = [];
    fillSlot(w, 1, ev);
    expect(ev).toMatchObject([{ k: 'spawn', p: 1 }]);
    expect(w.players[1]!).toMatchObject({ present: true, alive: true, kills: 0 });
  });
  it('switching teams costs a respawn but no points', () => {
    const w = row(4, true);
    swapTeams(w, 0, 1, []);
    expect(w.team).toEqual([1, 0, 0, 1]);
    expect(w.players[0]!.alive).toBe(false);
    step(w, {}, 125);
    expect(w.players[0]!.alive).toBe(true);
    expect(w.scores).toEqual([0, 0]);
    expect(w.players[0]!.deaths).toBe(0);
  });
  it('one player can practise alone', () => {
    const w = createWorld(1, makeRules(1));
    step(w, { fwd: 1, fire: true }, 2000);
    expect(w.phase).toBe('playing');
  });
});

it('hit volume overlaps the movement box', () => {
  expect(overlaps({ x0: 0, x1: 1, y0: 0, y1: 1, z0: 0, z1: 1 }, { x0: 0.5, x1: 2, y0: 0, y1: 1, z0: 0, z1: 1 })).toBe(true);
});
