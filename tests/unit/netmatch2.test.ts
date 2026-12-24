import { expect, it } from 'vitest';
import { SCORE_LIMIT } from '../../src/sim/constants';
import { Rig } from './net.shared';

for (const seed of [3, 4])
  it(`plays a full match over a bad link and both sides agree (seed ${seed})`, () => {
    const r = new Rig(undefined, seed);
    const [a, b] = r.brains('medium', 'medium', seed);
    for (let i = 0; i < 1200 && r.host.world.phase !== 'over'; i++) r.run(60, a, b);
    r.run(60, a, b);
    const w = r.host.world;
    expect(w.phase).toBe('over');
    expect(Math.max(w.players[0].kills, w.players[1].kills)).toBe(SCORE_LIMIT);
    expect(Math.min(w.players[0].kills, w.players[1].kills)).toBeGreaterThan(0);
    const v = r.client.view(1)!;
    expect(v).toMatchObject({ phase: 'over', winner: w.winner });
    expect([v.foe.kills, v.self.kills]).toEqual([w.players[0].kills, w.players[1].kills]);
    const kills = (l: typeof r.hostEvents): number => l.filter((e) => e.k === 'kill').length;
    expect(kills(r.clientEvents)).toBe(kills(r.hostEvents));
    r.host.requestRematch();
    r.run(30);
    expect(r.client.status.rematch.foe).toBe(true);
    r.client.requestRematch();
    r.run(60);
    expect(r.client.view(1)).toMatchObject({ phase: 'countdown' });
    expect(r.client.view(1)!.self.kills).toBe(0);
  });
