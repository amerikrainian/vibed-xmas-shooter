import { describe, expect, it } from 'vitest';
import { MAX_SPEED } from '../../src/sim/constants';
import { anglesTo } from '../../src/sim/math';
import { neutralInput, placePlayer } from '../../src/sim/player';
import { InputQueue } from '../../src/net/host';
import { PROTOCOL, decodeInputs, decodeMessage, decodeSnapshot, encodeInputs, encodeMessage, encodeSnapshots } from '../../src/net/protocol';
import { createWorld } from '../../src/sim/world';
import { BAD_LINK, Rig, STEP } from './net.shared';

const WARM = 260; // handshake plus countdown

describe('150 ms round trip, 5% loss', () => {
  it('connects, starts together and measures the round trip', () => {
    const r = new Rig();
    r.run(WARM);
    expect(r.client.status.link).toBe('connected');
    expect(r.host.status.link).toBe('connected');
    expect(r.client.view(1)!.phase).toBe('playing');
    expect(r.client.status.rtt).toBeGreaterThan(130);
    expect(r.client.status.rtt).toBeLessThan(200);
    expect(r.net.lost / r.net.sent).toBeGreaterThan(0.02);
  });

  it('responds to local input on the very next tick and converges with the host', () => {
    const r = new Rig();
    r.run(WARM);
    const before = r.client.view(1)!.self;
    r.run(4, neutralInput, () => ({ ...r.client.idle, fwd: 1 }));
    const after = r.client.view(1)!.self;
    expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeGreaterThan(0.1);
    let n = 0;
    r.run(600, neutralInput, () => { n++; return { ...r.client.idle, fwd: 1, right: Math.sin(n / 30), yaw: n / 90, jump: n % 70 === 0 }; });
    expect(r.client.stats.worst).toBeLessThan(1);
    // Corrections are the exception, not the rule: 300 snapshots arrived.
    expect(r.client.stats.corrections).toBeLessThan(60);
    r.run(60);
    const c = r.client.view(1)!.self;
    const h = r.host.world.players[1]!;
    expect(Math.hypot(c.x - h.x, c.y - h.y, c.z - h.z)).toBeLessThan(0.02);
  });

  it('draws the opponent smoothly', () => {
    const r = new Rig();
    r.run(WARM);
    placePlayer(r.host.world.players[0]!, 0, 0, 12, 0);
    r.run(60);
    let last = r.client.view(1)!.players[0]!;
    let worst = 0;
    let n = 0;
    r.onTick = () => {
      const f = r.client.view(1)!.players[0]!;
      worst = Math.max(worst, Math.hypot(f.x - last.x, f.z - last.z));
      last = f;
    };
    r.run(400, () => ({ ...neutralInput(), right: Math.sin(++n / 40) }));
    expect(worst).toBeLessThan((MAX_SPEED / 60) * 3);
  });

  it('registers hits on a strafing target that the client is aiming at on its own screen', () => {
    const r = new Rig();
    r.run(WARM);
    const w = r.host.world;
    placePlayer(w.players[0]!, -9, 0, -11.5, 0);
    placePlayer(w.players[1]!, 3, 0, -11.5, 0);
    r.run(40);
    w.players[0]!.protect = 0;
    r.onTick = () => { w.players[0]!.hp = 100; };
    let n = 0;
    r.clientEvents.length = 0;
    r.run(150, () => ({ ...neutralInput(0), fwd: Math.sin(++n / 12) }), () => {
      const v = r.client.view(1)!;
      const a = anglesTo(v.players[0]!.x - v.self.x, v.players[0]!.y + 1 - (v.self.y + 1.6), v.players[0]!.z - v.self.z);
      return { ...neutralInput(a.yaw, a.pitch), fire: true };
    });
    r.run(30);
    const shots = r.clientEvents.filter((e) => e.k === 'shot' && e.p === 1).length;
    const hits = r.hostEvents.filter((e) => e.k === 'hit' && e.p === 1).length;
    expect(shots).toBeGreaterThan(15);
    expect(hits / shots).toBeGreaterThan(0.8);
    expect(r.clientEvents.filter((e) => e.k === 'hit' && e.p === 1).length).toBe(hits);
  });

  it('cannot be sped up by flooding inputs', () => {
    const q = new InputQueue();
    for (let s = 1; s <= 50; s++) q.push({ seq: s, view: 0, input: neutralInput() });
    q.next(0, 0);
    const a = q.ack;
    q.next(0, 0);
    expect(q.ack).toBe(a + 1);
    q.push({ seq: 1e9, view: 0, input: neutralInput() });
    q.push({ seq: 1, view: 0, input: neutralInput() });
    for (let i = 0; i < 60; i++) q.next(0, 0);
    expect(q.ack).toBe(50);
  });
});

describe('presence', () => {
  it('pauses when the client goes to the background and resumes when it returns', () => {
    const r = new Rig();
    r.run(WARM);
    r.client.setAway(true, r.net.now);
    r.clientRuns = false;
    r.run(60);
    const tick = r.host.world.tick;
    expect(r.host.status.link).toBe('reconnecting');
    r.run(300);
    expect(r.host.world.tick).toBe(tick);
    r.clientRuns = true;
    r.client.setAway(false, r.net.now);
    r.run(60);
    expect(r.host.status.link).toBe('connected');
    expect(r.client.status.link).toBe('connected');
    expect(r.host.world.tick).toBeGreaterThan(tick + 20);
  });

  it('pauses when the host goes to the background and resumes when it returns', () => {
    const r = new Rig();
    r.run(WARM);
    r.host.setAway(true, r.net.now);
    r.hostRuns = false;
    r.run(400);
    expect(r.client.status.link).toBe('reconnecting');
    r.hostRuns = true;
    r.host.setAway(false, r.net.now);
    r.run(60);
    expect(r.client.status.link).toBe('connected');
    expect(r.host.status.link).toBe('connected');
  });

  for (const who of ['client', 'host'] as const)
    it(`ends the match when the ${who} is gone for 15 seconds`, () => {
      const r = new Rig();
      r.run(WARM);
      const [gone, here] = who === 'client' ? [r.client, r.host] : [r.host, r.client];
      gone.setAway(true, r.net.now);
      if (who === 'client') r.clientRuns = false;
      else r.hostRuns = false;
      r.run(Math.round(14_000 / STEP));
      expect(here.status.link).toBe('reconnecting');
      r.run(Math.round(1_500 / STEP));
      expect(here.status).toMatchObject({ link: 'ended', end: 'timeout' });
      gone.setAway(false, r.net.now);
      expect(gone.status.link).toBe('ended');
    });

  it('survives a silent outage and a dead connection', async () => {
    const r = new Rig();
    r.run(WARM);
    r.net.down = true;
    r.run(240);
    expect(r.host.status.link).toBe('reconnecting');
    expect(r.client.status.link).toBe('reconnecting');
    r.net.down = false;
    r.run(60);
    expect(r.host.status.link).toBe('connected');
    expect(r.client.status.link).toBe('connected');

    const kills = (r.host.world.players[1]!.kills = 4);
    r.link.drop('ice failed');
    await r.runAsync(240);
    expect(r.host.status.link).toBe('connected');
    expect(r.client.status.link).toBe('connected');
    expect(r.client.view(1)!.self.kills).toBe(kills);
  });

  it('refuses a third player and tells the other side when one leaves', () => {
    const r = new Rig();
    r.run(WARM);
    const [h, c] = r.net.pair();
    const got: unknown[] = [];
    c.bind({ event: (d) => got.push(decodeMessage(d)), state: () => undefined, closed: () => undefined });
    r.host.accept(h);
    c.sendEvent(encodeMessage({ t: 'hello', v: PROTOCOL, token: 'guess', name: '' }));
    r.run(40);
    expect(got).toEqual([{ t: 'reject', reason: 'full' }]);
    expect(r.host.status.link).toBe('connected');
    r.client.dispose();
    r.run(40);
    expect(r.host.status).toMatchObject({ link: 'ended', end: 'left' });
  });

  it('fills the empty slot with a bot until someone joins, and again after they leave', () => {
    const r = new Rig(BAD_LINK, 3, 'easy');
    const kinds = (): string[] => r.host.roster.map((x) => x.kind);
    expect(kinds()).toEqual(['human', 'bot']);
    r.host.tick(neutralInput(), 1000);
    expect(r.host.world.tick).toBe(1);
    r.run(WARM);
    expect(r.host.status.link).toBe('connected');
    expect(kinds()).toEqual(['human', 'human']);
    r.client.dispose();
    r.run(300);
    expect(kinds()).toEqual(['human', 'bot']);
    expect(r.host.status.link).toBe('waiting');
    expect(r.host.world.phase).toBe('playing');
  });
});

describe('validation', () => {
  const w = createWorld(1);
  const snap = encodeSnapshots(w, false)(1, 5, 1);
  it('round-trips real messages', () => {
    expect(decodeSnapshot(snap)).toMatchObject({ tick: 0, ack: 5, phase: 'countdown' });
    const i = { ts: 5, inputs: [{ seq: 1, view: 2.5, input: { ...neutralInput(1, 0.5, 2), fire: true } }] };
    expect(decodeInputs(encodeInputs(i))).toEqual(i);
    const ev = { t: 'events' as const, ev: [{ k: 'boom' as const, at: [1, 2, 3] as [number, number, number], id: 4 }] };
    expect(decodeMessage(encodeMessage(ev))).toEqual(ev);
  });
  it('rejects malformed, oversized and out-of-range data without throwing', () => {
    const evil: unknown[] = [null, 1, '', '{', '[]', '{}', '[null]', new ArrayBuffer(8), 'x'.repeat(1e6), '{"t":"events","ev":[{"k":"shot"}]}', '{"t":"__proto__"}',
      '[1,[1,0,9,0,0,0,0,0]]', '[1,[1,0,0,0,0,0,99,0]]', '[1,[1,0,0,0,0,0,0,7]]', '[1,[1.5,0,0,0,0,0,0,0]]', '[1,[1,0,null,0,0,0,0,0]]', `[1${',[1,0,0,0,0,0,0,0]'.repeat(40)}]`];
    for (const e of evil) {
      expect(decodeInputs(e)).toBeNull();
      expect(decodeSnapshot(e)).toBeNull();
      expect(decodeMessage(e)).toBeNull();
    }
    // Damage every position of a valid snapshot in turn.
    const parts = snap.split(',');
    for (let i = 0; i < parts.length; i++) {
      const broken = [...parts];
      broken[i] = broken[i]!.replace(/-?[\d.]+/, '"x"');
      if (broken[i] !== parts[i]) expect(decodeSnapshot(broken.join(','))).toBeNull();
    }
  });
  it('drops a peer that keeps sending garbage', () => {
    const r = new Rig();
    r.run(WARM);
    const link = r.link;
    for (let i = 0; i < 40; i++) link.sendEvent('garbage');
    r.run(180);
    expect(link.open).toBe(false);
  });
});
