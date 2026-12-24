import { Bot, type Difficulty } from '../sim/bot';
import { DT, MAX_REWIND } from '../sim/constants';
import { lerp, lerpAngle } from '../sim/math';
import { clonePlayer, neutralInput } from '../sim/player';
import type { PlayerInput, PlayerState, SimEvent, World } from '../sim/types';
import { createWorld, resetMatch, stepWorld } from '../sim/world';
import { PROTOCOL, decodeInputs, decodeMessage, encodeMessage, encodeSnapshot, type Message, type WireInput } from './protocol';
import { RECONNECT_MS, SILENCE_MS, newStatus, type EndReason, type Session, type SessionStatus, type View } from './session';
import type { Transport } from './transport';

const SNAPSHOT_EVERY = 2;
const MAX_QUEUE = 8;
const MAX_REPEAT = 15;
const MAX_PACKETS_PER_SECOND = 240;
const MAX_BAD = 30;
const HELLO_MS = 8_000;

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
}

export interface HostOptions {
  seed: number;
  /** Bot that plays slot 1 whenever no human does; null leaves the slot empty. */
  bot: Difficulty | null;
  online: boolean;
  makeToken?: () => string;
}

/** Runs the authoritative simulation. Slot 0 is the local player; slot 1 is a bot or the remote peer. */
export class HostMatch implements Session {
  readonly world: World;
  readonly status: SessionStatus;
  /** Bot matches only. */
  paused = false;
  /** Set when a human takes over the slot or gives it back to the bot, for the UI to announce. */
  onOpponent: ((what: 'joined' | 'left' | 'timeout') => void) | null = null;
  private bot: Bot | null;
  private remote: Remote | null = null;
  private selfAway = false;
  private events: SimEvent[] = [];
  private prev: [PlayerState, PlayerState];
  private now = 0;
  private calls = 0;
  private candidates = 0;

  constructor(private readonly opts: HostOptions) {
    this.world = createWorld(opts.seed);
    this.bot = opts.bot ? new Bot(1, opts.bot, opts.seed ^ 0x5bd1e995) : null;
    this.status = newStatus(opts.online ? 'waiting' : 'local');
    this.prev = [clonePlayer(this.world.players[0]), clonePlayer(this.world.players[1])];
    this.events.push({ k: 'start' }, { k: 'spawn', p: 0, yaw: this.world.players[0].yaw });
  }

  get hasOpponent(): boolean { return this.bot !== null || this.remote !== null; }

  /** Takes a fresh connection. It becomes the opponent only after a valid hello. */
  accept(t: Transport): void {
    if (this.candidates >= 4 || this.status.link === 'ended') { t.close(); return; }
    this.candidates++;
    let packets = 0;
    let since = 0;
    let bad = 0;
    let mine: Remote | null = null;
    // Connections that never introduce themselves, or were refused, must not hold a place.
    const timer = setTimeout(() => { if (!mine) t.close(); }, HELLO_MS);
    const invalid = (): void => { if (++bad > MAX_BAD) t.close(); };
    t.bind({
      event: (d) => {
        const m = decodeMessage(d);
        if (!m) { invalid(); return; }
        if (mine) { if (mine === this.remote) this.onMessage(mine, m); return; }
        if (m.t === 'hello') mine = this.onHello(t, m.v, m.token);
      },
      state: (d) => {
        if (!mine || mine !== this.remote) return;
        if (this.now - since > 1000) { since = this.now; packets = 0; }
        if (++packets > MAX_PACKETS_PER_SECOND) return;
        const p = decodeInputs(d);
        if (!p) { invalid(); return; }
        mine.heard = this.now;
        mine.echo = p.ts;
        for (const i of p.inputs) mine.queue.push(i);
      },
      closed: () => {
        this.candidates--;
        clearTimeout(timer);
        if (mine && mine === this.remote) mine.linked = false;
      },
    });
  }

  private onHello(t: Transport, version: number, token: string): Remote | null {
    const refuse = (reason: 'full' | 'version'): null => { t.sendEvent(encodeMessage({ t: 'reject', reason })); return null; };
    if (version !== PROTOCOL) return refuse('version');
    if (this.remote) {
      if (token === '' || token !== this.remote.token) return refuse('full');
      // The same player on a new connection: carry on where they left off.
      const old = this.remote;
      const again: Remote = { ...old, transport: t, heard: this.now, away: false, linked: true };
      this.remote = again;
      old.transport.close();
      again.queue.clear();
      t.sendEvent(encodeMessage({ t: 'welcome', token }));
      return again;
    }
    const fresh = this.opts.makeToken?.() ?? 'loopback';
    const r: Remote = { transport: t, token: fresh, queue: new InputQueue(), echo: 0, heard: this.now, away: false, linked: true };
    this.remote = r;
    this.bot = null;
    this.status.link = 'connected';
    t.sendEvent(encodeMessage({ t: 'welcome', token: fresh }));
    this.restart();
    this.onOpponent?.('joined');
    return r;
  }

  private onMessage(r: Remote, m: Message): void {
    r.heard = this.now;
    if (m.t === 'away') r.away = true;
    else if (m.t === 'back') r.away = false;
    else if (m.t === 'bye') this.lose('left');
    else if (m.t === 'rematch' && this.world.phase === 'over') {
      this.status.rematch.foe = true;
      this.maybeRematch();
    }
  }

  tick(input: PlayerInput, now: number): void {
    this.now = now;
    this.calls++;
    if (this.status.link === 'ended' || this.paused) { this.hold(); return; }
    if (this.remote && !this.checkLink(this.remote)) { this.hold(); return; }
    if (!this.bot && !this.remote) { this.hold(); return; }

    this.prev = [clonePlayer(this.world.players[0]), clonePlayer(this.world.players[1])];
    let foeInput: PlayerInput;
    let rewind = 0;
    if (this.remote) {
      const q = this.remote.queue.next(this.world.players[1].yaw, this.world.players[1].pitch);
      foeInput = q.input;
      if (q.view !== null) rewind = Math.min(MAX_REWIND, Math.max(0, this.world.tick + 1 - q.view));
    } else foeInput = this.bot!.think(this.world);
    this.publish(stepWorld(this.world, [input, foeInput], [0, rewind]));
    if (this.remote && this.world.tick % SNAPSHOT_EVERY === 0) this.sendSnapshot(false);
  }

  private hold(): void {
    this.prev = [clonePlayer(this.world.players[0]), clonePlayer(this.world.players[1])];
  }

  /** True while the match may advance. */
  private checkLink(r: Remote): boolean {
    const s = this.status;
    const up = r.linked && !r.away && !this.selfAway && this.now - r.heard < SILENCE_MS;
    if (up) {
      if (s.link === 'reconnecting') { s.link = 'connected'; r.queue.clear(); }
      return true;
    }
    if (this.world.phase === 'over' && !r.linked) { this.lose('left'); return false; }
    if (s.link !== 'reconnecting') { s.link = 'reconnecting'; s.deadline = this.now + RECONNECT_MS; }
    if (this.now >= s.deadline) { this.lose(this.selfAway ? 'away' : 'timeout'); return false; }
    if (this.calls % 6 === 0 && !this.selfAway) this.sendSnapshot(true);
    return false;
  }

  private sendSnapshot(paused: boolean): void {
    const r = this.remote;
    if (r?.linked) r.transport.sendState(encodeSnapshot(this.world, r.queue.ack, r.echo, paused));
  }

  private publish(ev: SimEvent[]): void {
    if (ev.length === 0) return;
    this.events.push(...ev);
    if (this.remote?.linked) this.remote.transport.sendEvent(encodeMessage({ t: 'events', ev }));
  }

  /** The human opponent is gone for good. A bot takes over if one was asked for, otherwise the session ends. */
  private lose(reason: EndReason): void {
    const r = this.remote;
    this.remote = null;
    if (r?.linked) { r.transport.sendEvent(encodeMessage({ t: 'bye' })); setTimeoutSafe(() => r.transport.close()); }
    if (this.opts.bot && reason !== 'away') {
      this.bot = new Bot(1, this.opts.bot, this.world.rng);
      this.status.link = 'waiting';
      this.restart();
      this.onOpponent?.(reason === 'timeout' ? 'timeout' : 'left');
    } else {
      this.status.link = 'ended';
      this.status.end = reason;
    }
  }

  private restart(): void {
    const ev: SimEvent[] = [];
    this.status.rematch = { self: false, foe: false };
    resetMatch(this.world, ev);
    this.hold();
    this.publish(ev);
  }

  requestRematch(): void {
    if (this.world.phase !== 'over') return;
    this.status.rematch.self = true;
    if (this.remote?.linked) this.remote.transport.sendEvent(encodeMessage({ t: 'rematch' }));
    this.maybeRematch();
  }

  private maybeRematch(): void {
    const { self, foe } = this.status.rematch;
    if (self && (foe || this.bot)) this.restart();
  }

  setAway(away: boolean, now: number): void {
    this.now = now;
    if (this.status.link === 'local' || this.status.link === 'ended') return;
    this.selfAway = away;
    const r = this.remote;
    if (!r) return;
    if (r.linked) r.transport.sendEvent(encodeMessage({ t: away ? 'away' : 'back' }));
    if (away) this.checkLink(r);
    else if (this.status.link === 'reconnecting' && now >= this.status.deadline) this.lose('away');
    else r.heard = now;
  }

  view(alpha: number): View {
    const w = this.world;
    const mix = (i: 0 | 1): PlayerState => {
      const a = this.prev[i];
      const b = w.players[i];
      if (Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) > 2) return b;
      return { ...b, x: lerp(a.x, b.x, alpha), y: lerp(a.y, b.y, alpha), z: lerp(a.z, b.z, alpha), yaw: lerpAngle(a.yaw, b.yaw, alpha), pitch: lerp(a.pitch, b.pitch, alpha) };
    };
    const back = (1 - alpha) * DT;
    return {
      slot: 0, self: mix(0), foe: mix(1), phase: w.phase, phaseTicks: w.phaseTicks, winner: w.winner, pickups: w.pickups,
      projectiles: w.projectiles.map((q) => ({ ...q, x: q.x - q.vx * back, y: q.y - q.vy * back, z: q.z - q.vz * back })),
    };
  }

  takeEvents(): SimEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  dispose(): void {
    const r = this.remote;
    this.remote = null;
    this.status.link = 'ended';
    if (r?.linked) { r.transport.sendEvent(encodeMessage({ t: 'bye' })); setTimeoutSafe(() => r.transport.close()); }
  }
}

/** Gives a last reliable message time to leave before the connection closes. */
function setTimeoutSafe(f: () => void): void { setTimeout(f, 300); }
