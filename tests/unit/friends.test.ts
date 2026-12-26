import { describe, expect, it } from 'vitest';
import { Friends, MAX_FRIENDS, friendName } from '../../src/friends';
import { findRoom, randomCode, randomRoom, validFriendCode, validRoom } from '../../src/net/codes';
import { ClientMatch } from '../../src/net/client';
import { HostMatch } from '../../src/net/host';
import { LoopbackNetwork } from '../../src/net/loopback';
import { decodeMessage } from '../../src/net/protocol';
import { makeRules } from '../../src/sim/world';
import { neutralInput } from '../../src/sim/player';
import { BAD_LINK, STEP } from './net.shared';

const memory = (start: Record<string, string> = {}): Pick<Storage, 'getItem' | 'setItem'> => {
  const m = new Map(Object.entries(start));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); } };
};

describe('room codes', () => {
  it('are drawn in the form that is accepted', () => {
    for (let i = 0; i < 200; i++) expect(validRoom(randomRoom())).toBe(true);
    expect(validFriendCode(randomCode())).toBe(true);
  });
  it.each([
    ['012345', '012345'], [' 0 1 2 3 4 5 ', '012345'], ['012-345', '012345'],
    ['https://x.io/game/#room=012345', '012345'], ['Join me: https://x.io/#room=012345 now', '012345'], ['The code is 012345.', '012345'],
    ['01234', null], ['0123456', null], ['nonsense', null], ['', null], ['https://x.io/#room=nope', null],
  ])('are found in %j', (text, code) => { expect(findRoom(text)).toBe(code); });
});

describe('friends', () => {
  it('survive a reload, latest first, without duplicates and up to a limit', () => {
    const store = memory();
    const f = new Friends(store);
    const ids = Array.from({ length: MAX_FRIENDS + 1 }, () => randomCode());
    for (const id of ids) f.keep(id, randomCode(), 'Ada', 5);
    f.keep(ids[4]!, randomCode(), 'Bo', 6);
    const again = new Friends(store);
    expect(again.list).toEqual(f.list);
    expect(again.secret).toBe(f.secret);
    expect(again.pairing().id).toBe(f.pairing().id);
    expect(again.list).toHaveLength(MAX_FRIENDS);
    expect(again.list[0]).toMatchObject({ id: ids[4], name: 'Bo' });
    expect(new Set(again.list.map((x) => x.id)).size).toBe(MAX_FRIENDS);
    again.forget(ids[4]!);
    expect(new Friends(store).list.some((x) => x.id === ids[4])).toBe(false);
  });
  it('start afresh from damaged or missing storage', () => {
    for (const bad of ['{', 'null', '[]', '{"id":3,"list":[null,{"id":"x"}]}']) expect(new Friends(memory({ 'arena-friends-v1': bad })).list).toEqual([]);
    expect(new Friends({ getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } }).list).toEqual([]);
  });
  it('never include this device, and have something to be called by', () => {
    const f = new Friends(memory());
    f.keep(f.pairing().id, randomCode(), 'Me');
    expect(f.list).toEqual([]);
    expect(friendName({ id: '', code: '', name: '', at: Date.UTC(2026, 11, 26, 12) })).toBe('unnamed friend from December 26');
  });
});

describe('pairing', () => {
  function meet(host: Friends, guest: Friends, size = 2): void {
    const net = new LoopbackNetwork(BAD_LINK, 3);
    net.now = 1000;
    const h = new HostMatch({ seed: 1, bot: null, online: true, rules: makeRules(size), name: 'Hana', pairing: host.pairing(host.list[0]) });
    const [a, b] = net.pair();
    h.accept(a);
    const c = new ClientMatch(b, { name: 'Gus', pairing: guest.pairing() });
    for (let i = 0; i < 90; i++) { net.advance(STEP); h.tick(neutralInput(), net.now); c.tick(neutralInput(), net.now); }
    expect(c.status.link).toBe('connected');
  }
  it('gives both players of a duel the same code and each other\'s name, and keeps the code next time', () => {
    const [host, guest] = [new Friends(memory()), new Friends(memory())];
    meet(host, guest);
    expect(host.list).toMatchObject([{ id: guest.pairing().id, name: 'Gus' }]);
    expect(guest.list).toMatchObject([{ id: host.pairing().id, name: 'Hana', code: host.list[0]!.code }]);
    const { code } = host.list[0]!;
    meet(guest, host);
    expect([host.list.length, guest.list.length, host.list[0]!.code, guest.list[0]!.code]).toEqual([1, 1, code, code]);
  });
  it('does not happen in larger matches', () => {
    const [host, guest] = [new Friends(memory()), new Friends(memory())];
    meet(host, guest, 3);
    expect([host.list, guest.list]).toEqual([[], []]);
  });
  it('refuses malformed messages', () => {
    const id = randomCode();
    expect(decodeMessage(JSON.stringify({ t: 'pair', id, code: '' }))).toEqual({ t: 'pair', id, code: '' });
    for (const m of [{ id: 'x', code: '' }, { id, code: 'x' }, { id }, { code: id }]) expect(decodeMessage(JSON.stringify({ t: 'pair', ...m }))).toBeNull();
  });
});
