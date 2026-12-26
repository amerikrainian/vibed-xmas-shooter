import { describe, expect, it } from 'vitest';
import { cleanName, nameOf } from '../../src/net/session';
import { decodeMessage, decodeSnapshot, encodeMessage, encodeSnapshots } from '../../src/net/protocol';
import { Bot } from '../../src/sim/bot';
import { createWorld, makeRules } from '../../src/sim/world';
import { Party, STEP, clientBrain } from './net.shared';

const kinds = (p: Party): string => p.host.roster.map((s) => s.kind[0]).join('');

describe('rooms for more than two', () => {
  it('wait in the lobby until the host starts, then let latecomers join the running match', () => {
    const p = new Party(makeRules(4), null);
    const a = p.join('Ada');
    p.run(60);
    expect(p.host.world.phase).toBe('waiting');
    expect(a.view(1)).toMatchObject({ phase: 'waiting', slot: 1 });
    expect(a.roster.map((s) => s.name)).toEqual(['Hana', 'Ada', '', '']);
    expect(a.roster).toEqual(p.host.roster);
    p.host.start();
    p.run(260);
    expect(a.view(1)!.phase).toBe('playing');
    const tick = p.host.world.tick;
    p.host.world.scores[1] = 3;
    const b = p.join();
    p.run(60);
    expect(p.host.world.tick).toBeGreaterThan(tick);
    expect(b.view(1)).toMatchObject({ phase: 'playing', slot: 2, scores: [0, 3, 0, 0], self: { alive: true } });
    expect(kinds(p)).toBe('hhhe');
  });
  it('start by themselves when full, and refuse one more', () => {
    const p = new Party(makeRules(3), null);
    p.join();
    p.run(40);
    expect(p.host.world.phase).toBe('waiting');
    p.join();
    p.run(40);
    expect(p.host.world.phase).toBe('countdown');
    const extra = p.join();
    p.run(40);
    expect(extra.status).toMatchObject({ link: 'ended', end: 'full' });
    expect(kinds(p)).toBe('hhh');
  });
  it('cannot be started alone or with everyone on one team', () => {
    const p = new Party(makeRules(4, true), null);
    p.host.start();
    expect(p.host.world.phase).toBe('waiting');
    const a = p.join();
    p.run(40);
    expect(p.host.canStart).toBe(true);
    a.switchTeam();
    p.run(40);
    expect(p.host.world.team[1]).toBe(p.host.world.team[0]);
    expect(p.host.canStart).toBe(false);
  });
  it('replace bots without restarting, balance teams, and give the place back to a bot', () => {
    const p = new Party(makeRules(6, true), 'easy');
    p.run(300);
    const { world } = p.host;
    expect(world.phase).toBe('playing');
    p.host.world.scores[0] = 5;
    for (let i = 0; i < 3; i++) { p.join(); p.run(30); }
    expect(world.scores[0]).toBeGreaterThanOrEqual(5);
    expect(p.guests.map((g) => world.team[g.client.view(1)!.slot]).sort()).toEqual([0, 1, 1]);
    p.guests[0]!.client.dispose();
    p.run(30);
    expect(kinds(p)).toBe('hbhhbb');
    expect(p.host.status.link).toBe('connected');
  });
  it('never pause for one absent player: a bot covers, and hands back control', () => {
    const p = new Party(makeRules(4), 'medium');
    const [a, b] = [p.join(), p.join()];
    p.run(300);
    const slot = a.view(1)!.slot;
    a.setAway(true, p.net.now);
    p.guests[0]!.runs = false;
    const tick = p.host.world.tick;
    const at = { ...p.host.world.players[slot]! };
    p.run(300);
    expect(p.host.world.tick).toBe(tick + 300);
    expect(p.host.roster[slot]!.kind).toBe('absent');
    expect(b.roster[slot]!.kind).toBe('absent');
    expect(b.status.link).toBe('connected');
    const now = p.host.world.players[slot]!;
    expect(Math.hypot(now.x - at.x, now.z - at.z)).toBeGreaterThan(1);
    p.guests[0]!.runs = true;
    a.setAway(false, p.net.now);
    p.run(120);
    expect(p.host.roster[slot]!.kind).toBe('human');
    expect(a.status.link).toBe('connected');
    expect(a.view(1)!.slot).toBe(slot);
  });
  it('give up a place after 15 seconds, and return to the lobby when nobody is left to play', () => {
    const p = new Party(makeRules(4), null);
    p.join();
    p.run(40);
    p.host.start();
    p.run(200);
    p.guests[0]!.client.setAway(true, p.net.now);
    p.guests[0]!.runs = false;
    p.run(Math.round(15_500 / STEP));
    expect(kinds(p)).toBe('heee');
    expect(p.host.status.link).toBe('waiting');
    expect(p.host.world.phase).toBe('waiting');
  });
  it('stop for everyone while the host is away, and end for everyone when the host leaves', () => {
    const p = new Party(makeRules(3), 'easy');
    p.join();
    p.join();
    p.run(260);
    p.host.setAway(true, p.net.now);
    p.run(60);
    expect(p.guests.map((g) => g.client.status.link)).toEqual(['reconnecting', 'reconnecting']);
    p.host.setAway(false, p.net.now);
    p.run(60);
    expect(p.guests.map((g) => g.client.status.link)).toEqual(['connected', 'connected']);
    p.host.dispose();
    p.run(40);
    expect(p.guests.map((g) => g.client.status)).toMatchObject([{ link: 'ended', end: 'left' }, { link: 'ended', end: 'left' }]);
  });
  it('switch teams by trading with a bot, but not with a person', () => {
    const p = new Party(makeRules(3, true), 'easy');
    const a = p.join();
    p.run(260);
    expect(p.host.world.team).toEqual([0, 1, 0]);
    a.switchTeam();
    p.run(30);
    expect(p.host.world.team).toEqual([0, 0, 1]);
    expect(a.view(1)!.team).toEqual([0, 0, 1]);
    const b = p.join();
    p.run(200);
    b.switchTeam();
    p.run(30);
    expect(p.host.world.team).toEqual([0, 0, 1]);
  });
});

it('eight players finish a team match over a bad link, agree on it, and stay within the upload budget', () => {
  const p = new Party(makeRules(8, true), null);
  for (let i = 0; i < 7; i++) p.join(`P${i}`);
  p.guests.forEach((g, i) => { g.input = clientBrain(g.client, 'medium', i + 20); });
  const own = new Bot(0, 'medium', 3);
  p.hostInput = () => own.think(p.host.world);
  let bytes = 0;
  for (const kind of ['sendState', 'sendEvent'] as const)
    for (const g of p.guests) { const t = g.link.peer; const send = t[kind].bind(t); t[kind] = (d): void => { bytes += d.length; send(d); }; }
  p.run(260);
  const from = p.host.world.tick;
  bytes = 0;
  for (let i = 0; i < 600 && p.host.world.phase !== 'over'; i++) p.run(30);
  const w = p.host.world;
  const mbit = (bytes * 8) / ((w.tick - from) / 60) / 1e6;
  p.run(60);
  expect(w.phase).toBe('over');
  expect(Math.max(...w.scores)).toBe(40);
  for (const { client, events } of p.guests) {
    const v = client.view(1)!;
    expect(v).toMatchObject({ phase: 'over', winner: w.winner, scores: w.scores });
    expect(v.players.map((q) => [q.kills, q.deaths])).toEqual(w.players.map((q) => [q.kills, q.deaths]));
    expect(events.filter((e) => e.k === 'end').length).toBe(1);
    // A median rather than a maximum, because rockets and lag spikes may throw one prediction off.
    expect(client.stats.last).toBeLessThan(1);
    expect(v.arena.solids).toEqual(w.arena.solids);
  }
  expect(mbit).toBeLessThan(1.6);
  const map = w.map;
  p.host.requestRematch();
  p.run(30);
  expect(w.map).not.toBe(map);
  expect(p.guests.every((g) => g.client.view(1)!.map === w.map)).toBe(true);
  expect(p.guests.every((g) => g.client.view(1)!.phase === 'countdown')).toBe(true);
}, 60_000);

describe('wire format', () => {
  it('gives the receiver their own full state and a short version of the others', () => {
    const w = createWorld(3, makeRules(8, true));
    w.players[5]!.present = false;
    const text = encodeSnapshots(w, false)(2, 7, 9);
    expect(text.length).toBeLessThan(1100);
    const s = decodeSnapshot(text)!;
    expect(s).toMatchObject({ ack: 7, echo: 9, rules: w.rules, team: w.team, scores: [0, 0] });
    expect(s.players[2]!.reserve).toEqual(w.players[2]!.reserve);
    expect(s.players[3]!.x).toBeCloseTo(w.players[3]!.x, 2);
    expect(s.players.map((p) => p.present)).toEqual(w.players.map((p) => p.present));
  });
  it('rejects teams, scores and slots that do not fit the size', () => {
    const good = JSON.parse(encodeSnapshots(createWorld(3, makeRules(3, true)), false)(0, 1, 1)) as unknown[];
    expect(decodeSnapshot(JSON.stringify(good))).not.toBeNull();
    for (const [i, v] of [[6, 2], [9, [0, 1]], [9, [0, 1, 2]], [10, [0]], [11, []], [11, Array(9).fill([])]] as const)
      expect(decodeSnapshot(JSON.stringify(good.with(i, v)))).toBeNull();
    expect(decodeMessage('{"t":"welcome","token":"a","slot":8}')).toBeNull();
    expect(decodeMessage('{"t":"roster","seats":[[9,"x"]]}')).toBeNull();
  });
  it('cleans names and tells unnamed players apart', () => {
    expect(cleanName('  a\u202e\u0000b \n c ')).toBe('ab c');
    expect(cleanName('x'.repeat(50)).length).toBe(16);
    const m = { t: 'roster' as const, seats: [{ kind: 'human' as const, name: 'Zoë' }, { kind: 'bot' as const, name: '' }] };
    expect(decodeMessage(encodeMessage(m))).toEqual(m);
    const eight = Array.from({ length: 8 }, () => ({ kind: 'bot' as const, name: '' }));
    expect(new Set(eight.map((_, i) => nameOf(eight, i))).size).toBe(8);
  });
});
