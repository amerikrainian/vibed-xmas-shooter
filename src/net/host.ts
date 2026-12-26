import { Bot, type Difficulty } from '../sim/bot';
import { DT, MAX_REWIND } from '../sim/constants';
import { lerp, lerpAngle } from '../sim/math';
import { randomMap } from '../sim/maps';
import { navFor } from '../sim/nav';
import { clonePlayer, neutralInput } from '../sim/player';
import type { PlayerInput, PlayerState, Rules, SimEvent, Slot, World } from '../sim/types';
import { clearSlot, createWorld, fillSlot, makeRules, resetMatch, stepWorld, swapTeams } from '../sim/world';
import { MAX_EVENTS, PROTOCOL, decodeInputs, decodeMessage, encodeMessage, encodeSnapshots, type Message, type WireInput } from './protocol';
import { RECONNECT_MS, SILENCE_MS, newStatus, cleanName, type EndReason, type Seat, type Session, type Pairing, type SessionStatus, type View } from './session';
import type { Transport } from './transport';

/** Ticks between snapshots: 30 a second in a duel, 20 with more receivers, which keeps the host's upload near 1 Mbit/s. */
const SNAPSHOT_EVERY = [2, 3] as const;
const MAX_QUEUE = 8;
const MAX_REPEAT = 15;
const MAX_PACKETS_PER_SECOND = 240;
const MAX_BAD = 30;
const HELLO_MS = 8_000;
const SWITCH_TEAM_MS = 3_000;

/** Per-peer input buffer: exactly one input is consumed per tick, so sending faster never moves faster. */
export class InputQueue {
  private items: WireInput[] = [];
  private last: WireInput | null = null;
  private repeats = 0;
  private low = Infinity;
  private window = 0;
  ack = 0;

  push(i: WireInput): void {
    if (i.seq <= this.ack || i.seq > this.ack + 600 || this.items.some((x) => x.seq === i.seq)) return;
    this.items.push(i);
    this.items.sort((a, b) => a.seq - b.seq);
    if (this.items.length > 60) this.items.shift();
  }

  clear(): void {
    this.ack = this.items.at(-1)?.seq ?? this.ack;
    this.items = [];
    this.last = null;
    this.low = Infinity;
    this.window = 0;
  }

  next(yaw: number, pitch: number): { input: PlayerInput; view: number | null } {
    this.low = Math.min(this.low, this.items.length);
    if (++this.window >= 60) {
      // A queue that never empties is pure delay.
      if (this.low >= 3) this.skip();
      this.low = Infinity;
      this.window = 0;
    }
    while (this.items.length > MAX_QUEUE) this.skip();
    const item = this.items.shift();
    if (item) {
      this.ack = item.seq;
      this.last = item;
      this.repeats = 0;
      return { input: item.input, view: item.view };
    }
    if (this.last && ++this.repeats <= MAX_REPEAT) return { input: this.last.input, view: this.last.view + this.repeats };
    return { input: neutralInput(yaw, pitch, this.last?.input.weapon ?? 0), view: null };
  }

  /** Drops the oldest input but keeps its button presses. */
  private skip(): void {
    const a = this.items.shift();
    const b = this.items[0];
    if (!a || !b) return;
    b.input = { ...b.input, fire: b.input.fire || a.input.fire, jump: b.input.jump || a.input.jump, reload: b.input.reload || a.input.reload };
  }
}

interface Remote {
  transport: Transport;
  token: string;
  queue: InputQueue;
  echo: number;
  heard: number;
  away: boolean;
  linked: boolean;
  /** Clock time at which an absent player's place is given up; 0 while they are here. */
  deadline: number;
  switched: number;
  paired: boolean;
}
/** What drives a slot. A remote player's slot also has a bot while they are absent, if bots fill slots. */
interface Driver { name: string; bot: Bot | null; remote: Remote | null }

export interface HostOptions {
  seed: number;
  /** Bots that play every slot without a human; null leaves those slots empty. */
  bot: Difficulty | null;
  online: boolean;
  /** Default: a duel. */
  rules?: Rules;
  /** Play on this level every time. Default: a different one for each match. */
  map?: number;
  name?: string;
  makeToken?: () => string;
  /** Remembers the opponent of a duel. */
  pairing?: Pairing;
}

/**
 * Runs the authoritative simulation. Slot 0 is the local player; the rest are bots, remote players or empty.
 *
 * A duel stops while either player is away and ends if they do not return. A larger match never waits for one player:
 * a bot covers for them, or they stand still, and then the slot is given up.
 */
export class HostMatch implements Session {
  readonly world: World;
  readonly status: SessionStatus;
  roster: readonly Seat[] = [];
  /** Offline matches only. */
  paused = false;
  private readonly drivers: Driver[];
  private readonly duel: boolean;
  private selfAway = false;
  private events: SimEvent[] = [];
  private prev: PlayerState[] = [];
  private now = 0;
  private calls = 0;
  private candidates = 0;

  private readonly mapRnd: { rng: number };

  constructor(private readonly opts: HostOptions) {
    const rules = opts.rules ?? makeRules(2);
    this.mapRnd = { rng: opts.seed ^ 0x2f6e2b1 };
    this.duel = rules.size === 2;
    this.world = createWorld(opts.seed, rules, this.nextMap());
    this.status = newStatus(opts.online ? 'waiting' : 'local');
    this.drivers = this.world.players.map((_, i) => ({ name: i === 0 ? cleanName(opts.name ?? '') : '', bot: i > 0 ? this.makeBot(i) : null, remote: null }));
    if (this.fill || rules.size === 1) this.events.push({ k: 'start' }, { k: 'spawn', p: 0, yaw: this.world.players[0]!.yaw });
    else {
      this.world.phase = 'waiting';
      for (let i = 1; i < rules.size; i++) clearSlot(this.world, i);
    }
    this.hold();
    this.updateRoster();
    this.prepare();
  }

  private nextMap(): number { return this.opts.map ?? randomMap(this.mapRnd, (this.opts.rules ?? makeRules(2)).size); }
  /** Works out the paths now, while nobody is moving yet, rather than when the first bot needs one. */
  private prepare(): void { if (this.fill) navFor(this.world.arena); }
  private get fill(): boolean { return this.opts.bot !== null; }
  private get remotes(): Remote[] { return this.drivers.flatMap((d) => (d.remote ? [d.remote] : [])); }
  private makeBot(slot: Slot): Bot | null { return this.opts.bot ? new Bot(slot, this.opts.bot, (this.opts.seed ^ 0x5bd1e995) + slot * 7919) : null; }
  /** Whether there are two sides to play against each other. */
  get canStart(): boolean {
    const { players, team } = this.world;
    return new Set(team.filter((_, i) => players[i]!.present)).size > 1;
  }

  /** Takes a fresh connection. It gets a slot only after a valid hello. */
  accept(t: Transport): void {
    if (this.candidates >= this.drivers.length + 2 || this.status.link === 'ended') { t.close(); return; }
    this.candidates++;
    let packets = 0;
    let since = 0;
    let bad = 0;
    let mine: Slot = -1;
    // A slot can pass to someone else, or to the same player on a newer connection.
    const remote = (): Remote | null => { const r = this.drivers[mine]?.remote; return r?.transport === t ? r : null; };
    // Connections that never introduce themselves, or were refused, must not hold a place.
    const timer = setTimeout(() => { if (mine < 0) t.close(); }, HELLO_MS);
    const invalid = (): void => { if (++bad > MAX_BAD) t.close(); };
    t.bind({
      event: (d) => {
        const m = decodeMessage(d);
        if (!m) { invalid(); return; }
        const r = remote();
        if (r) this.onMessage(mine, r, m);
        else if (mine < 0 && m.t === 'hello') mine = this.onHello(t, m.v, m.token, m.name);
      },
      state: (d) => {
        const r = remote();
        if (!r) return;
        if (this.now - since > 1000) { since = this.now; packets = 0; }
        if (++packets > MAX_PACKETS_PER_SECOND) return;
        const p = decodeInputs(d);
        if (!p) { invalid(); return; }
        r.heard = this.now;
        r.echo = p.ts;
        for (const i of p.inputs) r.queue.push(i);
      },
      closed: () => {
        this.candidates--;
        clearTimeout(timer);
        const r = remote();
        if (r) r.linked = false;
      },
    });
  }

  /** Returns the slot given to the connection, or -1. */
  private onHello(t: Transport, version: number, token: string, name: string): Slot {
    const refuse = (reason: 'full' | 'version'): Slot => { t.sendEvent(encodeMessage({ t: 'reject', reason })); return -1; };
    if (version !== PROTOCOL) return refuse('version');
    const known = token === '' ? -1 : this.drivers.findIndex((d) => d.remote?.token === token);
    if (known >= 0) {
      // The same player on a new connection: carry on where they left off.
      const old = this.drivers[known]!.remote!;
      const again: Remote = { ...old, transport: t, heard: this.now, away: false, linked: true };
      this.drivers[known]!.remote = again;
      old.transport.close();
      again.queue.clear();
      t.sendEvent(encodeMessage({ t: 'welcome', token, slot: known }));
      this.updateRoster(t);
      return known;
    }
    const slot = this.freeSlot();
    if (slot < 0) return refuse('full');
    const fresh = this.opts.makeToken?.() ?? `loopback${slot}`;
    this.drivers[slot] = { name, bot: null, remote: { transport: t, token: fresh, queue: new InputQueue(), echo: 0, heard: this.now, away: false, linked: true, deadline: 0, switched: -Infinity, paired: false } };
    this.status.link = 'connected';
    t.sendEvent(encodeMessage({ t: 'welcome', token: fresh, slot }));
    const ev: SimEvent[] = [];
    fillSlot(this.world, slot, ev);
    this.updateRoster();
    // A duel starts over for a new opponent, and a full lobby has nothing left to wait for. Otherwise they join what is going on.
    if (this.duel || (this.world.phase === 'waiting' && this.canStart && this.drivers.every((d, i) => i === 0 || d.remote))) this.restart();
    else { this.hold(); this.publish(ev); }
    return slot;
  }

  /** The slot for the next player: on the team with fewer humans, and then the first one. */
  private freeSlot(): Slot {
    const { team } = this.world;
    const humans = (t: number): number => this.drivers.filter((d, i) => team[i] === t && (i === 0 || d.remote)).length;
    let best = -1;
    this.drivers.forEach((d, i) => { if (i > 0 && !d.remote && (best < 0 || humans(team[i]!) < humans(team[best]!))) best = i; });
    return best;
  }

  /** Tells everyone who is here, if that has changed. `fresh` is a new connection that needs telling either way. */
  private updateRoster(fresh?: Transport): void {
    const seats = this.drivers.map((d, i): Seat => ({
      name: d.name, kind: i === 0 ? 'human' : d.remote ? (d.remote.deadline > 0 && !this.duel ? 'absent' : 'human') : d.bot ? 'bot' : 'empty',
    }));
    this.world.human = seats.map((s) => s.kind === 'human');
    const m = encodeMessage({ t: 'roster', seats });
    if (m !== encodeMessage({ t: 'roster', seats: [...this.roster] })) { this.roster = seats; this.broadcast(m); }
    else fresh?.sendEvent(m);
  }

  private broadcast(data: string): void { for (const r of this.remotes) if (r.linked) r.transport.sendEvent(data); }

  private onMessage(slot: Slot, r: Remote, m: Message): void {
    r.heard = this.now;
    if (m.t === 'away') r.away = true;
    else if (m.t === 'back') r.away = false;
    else if (m.t === 'bye') this.lose(slot, 'left');
    else if (m.t === 'team') this.trade(slot, r);
    else if (m.t === 'pair') {
      const { pairing } = this.opts;
      if (!this.duel || !pairing || r.paired) return;
      r.paired = true;
      const code = pairing.makeCode();
      pairing.keep(m.id, code, this.drivers[slot]!.name);
      r.transport.sendEvent(encodeMessage({ t: 'pair', id: pairing.id, code }));
    }
    else if (m.t === 'rematch' && this.world.phase === 'over') {
      this.status.rematch.others = true;
      for (const o of this.remotes) if (o !== r && o.linked) o.transport.sendEvent(encodeMessage({ t: 'rematch' }));
      this.maybeRematch();
    }
  }

  tick(input: PlayerInput, now: number): void {
    this.now = now;
    this.calls++;
    if (this.status.link === 'ended' || this.paused || !this.checkLinks()) { this.hold(); return; }
    this.hold();
    const w = this.world;
    const rewind = this.drivers.map(() => 0);
    const inputs = this.drivers.map((d, i) => {
      if (i === 0) return input;
      const p = w.players[i]!;
      if (d.remote && d.remote.deadline === 0) {
        const q = d.remote.queue.next(p.yaw, p.pitch);
        if (q.view !== null) rewind[i] = Math.min(MAX_REWIND, Math.max(0, w.tick + 1 - q.view));
        return q.input;
      }
      return d.bot?.think(w) ?? neutralInput(p.yaw, p.pitch, p.weapon);
    });
    this.publish(stepWorld(w, inputs, rewind));
    if (w.tick % SNAPSHOT_EVERY[this.remotes.length > 1 ? 1 : 0] === 0) this.sendSnapshots(false);
  }

  /** Remembers where everyone is, as the point that drawing blends from. */
  private hold(): void { this.prev = this.world.players.map(clonePlayer); }

  /** Notices who has gone and who is back. True while the match may advance. */
  private checkLinks(): boolean {
    const s = this.status;
    if (this.remotes.length === 0) { if (s.link !== 'local') s.link = 'waiting'; return true; }
    if (this.selfAway) {
      if (s.link !== 'reconnecting') { s.link = 'reconnecting'; s.deadline = this.now + RECONNECT_MS; }
      if (this.now >= s.deadline) this.end('away');
      return false;
    }
    let gone = 0;
    for (let i = 1; i < this.drivers.length; i++) {
      const d = this.drivers[i]!;
      const r = d.remote;
      if (!r) continue;
      if (r.linked && !r.away && this.now - r.heard < SILENCE_MS) {
        if (r.deadline > 0) { r.deadline = 0; r.queue.clear(); d.bot = null; }
        continue;
      }
      if (this.world.phase === 'over' && !r.linked) { this.lose(i, 'left'); continue; }
      if (r.deadline === 0) { r.deadline = this.now + RECONNECT_MS; if (!this.duel) d.bot = this.makeBot(i); }
      if (this.now >= r.deadline) { this.lose(i, 'timeout'); continue; }
      gone = r.deadline;
    }
    this.updateRoster();
    // Losing somebody can end the session.
    if ((s.link as SessionStatus['link']) === 'ended') return false;
    if (gone > 0 && this.duel) {
      s.link = 'reconnecting';
      s.deadline = gone;
      if (this.calls % 6 === 0) this.sendSnapshots(true);
      return false;
    }
    s.link = this.remotes.length > 0 ? 'connected' : 'waiting';
    return true;
  }

  private sendSnapshots(paused: boolean): void {
    if (this.remotes.length === 0) return;
    const encode = encodeSnapshots(this.world, paused);
    this.drivers.forEach(({ remote: r }, i) => { if (r?.linked) r.transport.sendState(encode(i, r.queue.ack, r.echo)); });
  }

  private publish(ev: SimEvent[]): void {
    this.events.push(...ev);
    if (this.remotes.length > 0) for (let i = 0; i < ev.length; i += MAX_EVENTS) this.broadcast(encodeMessage({ t: 'events', ev: ev.slice(i, i + MAX_EVENTS) }));
  }

  /** A remote player is gone for good. A bot takes over if bots fill slots; otherwise the slot is empty again. */
  private lose(slot: Slot, reason: 'left' | 'timeout'): void {
    const r = this.drivers[slot]!.remote;
    if (r) this.dismiss(r);
    this.drivers[slot] = { name: '', bot: this.makeBot(slot), remote: null };
    if (this.duel && !this.fill) { this.status.link = 'ended'; this.status.end = reason; return; }
    if (!this.fill) {
      clearSlot(this.world, slot);
      // Back to the lobby when there is nobody left to play against.
      if (!this.canStart) { this.world.phase = 'waiting'; this.world.projectiles = []; }
    }
    if (this.remotes.length === 0) this.status.link = 'waiting';
    this.updateRoster();
    if (this.duel) this.restart();
  }

  /** Closes the room for everybody. */
  private end(reason: EndReason | null): void {
    for (const d of this.drivers) { if (d.remote) this.dismiss(d.remote); d.remote = null; }
    this.status.link = 'ended';
    if (reason) this.status.end = reason;
  }

  /** Says goodbye, and gives that message time to leave before the connection closes. */
  private dismiss(r: Remote): void {
    if (!r.linked) return;
    r.transport.sendEvent(encodeMessage({ t: 'bye' }));
    setTimeout(() => { r.transport.close(); }, 300);
  }

  private restart(): void {
    const ev: SimEvent[] = [];
    this.status.rematch = { self: false, others: false };
    resetMatch(this.world, ev, this.nextMap());
    this.prepare();
    this.hold();
    this.publish(ev);
  }

  /** Starts the match from the lobby without waiting for the remaining slots. */
  start(): void { if (this.world.phase === 'waiting' && this.canStart) this.restart(); }

  switchTeam(): void { this.trade(0, null); }

  private trade(slot: Slot, r: Remote | null): void {
    const w = this.world;
    if (!w.rules.teams || w.phase === 'over') return;
    if (r) { if (this.now - r.switched < SWITCH_TEAM_MS) return; r.switched = this.now; }
    const free = this.drivers.map((_, i) => i).filter((i) => i > 0 && !this.drivers[i]!.remote && w.team[i] !== w.team[slot]);
    const to = free.find((i) => !w.players[i]!.present) ?? free[0];
    if (to === undefined) return;
    const ev: SimEvent[] = [];
    swapTeams(w, slot, to, ev);
    this.publish(ev);
  }

  requestRematch(): void {
    if (this.world.phase !== 'over') return;
    this.status.rematch.self = true;
    this.broadcast(encodeMessage({ t: 'rematch' }));
    this.maybeRematch();
  }

  /** A duel needs both players to agree. In a larger match the host decides, so that one absent player cannot hold up the rest. */
  private maybeRematch(): void {
    const { self, others } = this.status.rematch;
    if (self && (others || !this.duel || this.remotes.length === 0) && (this.canStart || this.world.rules.size === 1)) this.restart();
  }

  setAway(away: boolean, now: number): void {
    this.now = now;
    if (this.status.link === 'local' || this.status.link === 'ended') return;
    this.selfAway = away;
    if (this.remotes.length === 0) return;
    this.broadcast(encodeMessage({ t: away ? 'away' : 'back' }));
    if (away) this.checkLinks();
    else if (this.status.link === 'reconnecting' && now >= this.status.deadline) this.end('away');
    else for (const r of this.remotes) r.heard = now;
  }

  view(alpha: number): View {
    const w = this.world;
    const players = w.players.map((b, i): PlayerState => {
      const a = this.prev[i]!;
      if (!b.alive || Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) > 2) return b;
      return { ...b, x: lerp(a.x, b.x, alpha), y: lerp(a.y, b.y, alpha), z: lerp(a.z, b.z, alpha), yaw: lerpAngle(a.yaw, b.yaw, alpha), pitch: lerp(a.pitch, b.pitch, alpha) };
    });
    const back = (1 - alpha) * DT;
    return {
      slot: 0, self: players[0]!, players, team: w.team, scores: w.scores, rules: w.rules, map: w.map, arena: w.arena,
      phase: w.phase, phaseTicks: w.phaseTicks, winner: w.winner, pickups: w.pickups,
      projectiles: w.projectiles.map((q) => ({ ...q, x: q.x - q.vx * back, y: q.y - q.vy * back, z: q.z - q.vz * back })),
    };
  }

  takeEvents(): SimEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  dispose(): void { this.end(null); }
}
