import { ARENA, type Arena } from '../sim/arena';
import { LAUNCHER, TICK_RATE } from '../sim/constants';
import { lerp, lerpAngle } from '../sim/math';
import { arenaFor } from '../sim/maps';
import { clonePlayer, neutralInput, stepPlayer } from '../sim/player';
import type { Phase, PlayerInput, PlayerState, SimEvent, Slot, Vec3 } from '../sim/types';
import { eyeOf, hitBox, hostile, traceShot, type Target } from '../sim/world';
import { PROTOCOL, decodeMessage, decodeSnapshot, encodeInputs, encodeMessage, quantizeInput, type Message, type Snapshot, type WireInput } from './protocol';
import { RECONNECT_MS, SILENCE_MS, newStatus, type EndReason, type Pairing, type Seat, type Session, type SessionStatus, type View } from './session';
import type { Transport } from './transport';

/** Everyone else is drawn this far in the past so there are nearly always two snapshots to blend. */
export const INTERP_TICKS = 6;
const REDUNDANCY = 5;
const MAX_PENDING = 90;
const REDIAL_MS = 1500;
const WELCOME_MS = 10_000;
const TICKS_PER_MS = TICK_RATE / 1000;

export interface ClientOptions { redial?: () => Promise<Transport>; seed?: number; name?: string; pairing?: Pairing }

/** Joins a hosted match: predicts the local player, reconciles with the host, interpolates everyone else. */
export class ClientMatch implements Session {
  readonly status: SessionStatus = newStatus('waiting');
  roster: readonly Seat[] = [];
  /** Known once the host has answered. Snapshots cannot be read before that. */
  private slot: Slot = -1;
  /** Prediction quality, for tests and the debug view. */
  readonly stats = { corrections: 0, worst: 0, last: 0 };
  private transport: Transport;
  private token = '';
  private now = 0;
  private heard = 0;
  private linked = true;
  private selfAway = false;
  private hostAway = false;
  private redialAt = 0;
  private dialing = false;
  private seq = 0;
  private pending: WireInput[] = [];
  private snaps: Snapshot[] = [];
  /** The level of the newest snapshot. */
  private arena: Arena = ARENA;
  private pred: PlayerState | null = null;
  private prevPred: PlayerState | null = null;
  private offset: Vec3 = [0, 0, 0];
  private clock: number | null = null;
  private events: SimEvent[] = [];
  private readonly rnd: { rng: number };

  constructor(transport: Transport, private readonly opts: ClientOptions = {}) {
    this.rnd = { rng: opts.seed ?? 1 };
    this.transport = transport;
    this.attach(transport);
  }

  private attach(t: Transport): void {
    this.transport = t;
    this.linked = true;
    t.bind({
      event: (d) => { const m = decodeMessage(d); if (m && t === this.transport) this.onMessage(m); },
      state: (d) => { const s = decodeSnapshot(d); if (s && t === this.transport) this.onSnapshot(s); },
      closed: () => { if (t === this.transport) this.linked = false; },
    });
    t.sendEvent(encodeMessage({ t: 'hello', v: PROTOCOL, token: this.token, name: this.opts.name ?? '' }));
  }

  private get latest(): Snapshot | null { return this.snaps.at(-1) ?? null; }
  private get phase(): Phase { return this.latest?.phase ?? 'countdown'; }

  private onMessage(m: Message): void {
    this.heard = this.now;
    switch (m.t) {
      case 'welcome':
        if (this.token === '' && this.opts.pairing) this.transport.sendEvent(encodeMessage({ t: 'pair', id: this.opts.pairing.id, code: '' }));
        this.token = m.token;
        this.slot = m.slot;
        this.hostAway = false;
        if (this.status.link === 'waiting') this.status.link = 'connected';
        break;
      case 'reject': this.finish(m.reason); break;
      case 'bye': this.finish('left'); break;
      case 'away': this.hostAway = true; break;
      case 'back': this.hostAway = false; break;
      case 'roster': this.roster = m.seats; break;
      case 'pair': if (m.code) this.opts.pairing?.keep(m.id, m.code, this.roster[0]?.name ?? ''); break;
      case 'rematch': this.status.rematch.others = true; break;
      case 'events':
        for (const e of m.ev) {
          if (e.k === 'start') this.status.rematch = { self: false, others: false };
          // Our own shots were already shown when we predicted them.
          if (!(e.k === 'shot' && e.p === this.slot)) this.events.push(e);
        }
        break;
      case 'hello': case 'team': break;
    }
  }

  private onSnapshot(s: Snapshot): void {
    if (!s.players[this.slot]) return;
    // Remembered by `arenaFor`, so this is only work when the level changes.
    const arena = arenaFor(s.map, s.rules.size);
    if (s.pickups.length !== arena.pickups.length) return;
    this.heard = this.now;
    if (s.echo > 0) this.status.rtt = this.status.rtt === 0 ? this.now - s.echo : lerp(this.status.rtt, this.now - s.echo, 0.1);
    const last = this.latest;
    if (last && s.tick <= last.tick) {
      if (s.tick === last.tick) last.paused = s.paused;
      return;
    }
    if (arena !== this.arena) { this.arena = arena; this.snaps = []; }
    this.snaps.push(s);
    if (this.snaps.length > 40) this.snaps.shift();
    const est = s.tick - this.now * TICKS_PER_MS;
    if (this.clock === null || Math.abs(est - this.clock) > 20) this.clock = est;
    else this.clock += (est - this.clock) * (est > this.clock ? 0.2 : 0.02);
    this.reconcile(s);
  }

  private reconcile(s: Snapshot): void {
    this.pending = this.pending.filter((i) => i.seq > s.ack);
    const next = clonePlayer(s.players[this.slot]!);
    for (const i of this.pending) this.predict(next, i.input, s.phase);
    const old = this.pred;
    if (old && this.prevPred) {
      const d: Vec3 = [old.x - next.x, old.y - next.y, old.z - next.z];
      const err = Math.hypot(...d);
      const jumped = err > 3 || old.alive !== next.alive;
      if (jumped) {
        this.offset = [0, 0, 0];
        this.prevPred = clonePlayer(next);
      } else {
        this.stats.last = err;
        if (err > 0.01) { this.stats.corrections++; this.stats.worst = Math.max(this.stats.worst, err); }
        // Keep what is on screen where it was and let the difference fade out.
        for (const k of [0, 1, 2] as const) this.offset[k] += d[k];
        this.prevPred.x -= d[0];
        this.prevPred.y -= d[1];
        this.prevPred.z -= d[2];
      }
    } else this.prevPred = clonePlayer(next);
    this.pred = next;
  }

  private predict(p: PlayerState, input: PlayerInput, phase: Phase): boolean {
    if (phase === 'countdown') p.weapon = input.weapon;
    return phase === 'playing' && p.alive && stepPlayer(p, input, this.arena);
  }

  tick(raw: PlayerInput, now: number): void {
    this.now = now;
    if (this.heard === 0) this.heard = now;
    if (this.status.link === 'ended') return;
    if (!this.checkLink()) { this.prevPred = this.pred && clonePlayer(this.pred); return; }
    const input = quantizeInput(raw);
    if (this.pred) {
      this.prevPred = clonePlayer(this.pred);
      this.offset = [this.offset[0] * 0.85, this.offset[1] * 0.85, this.offset[2] * 0.85];
      this.pending.push({ seq: ++this.seq, view: this.renderTick(), input });
      if (this.pending.length > MAX_PENDING) this.pending.shift();
      if (this.predict(this.pred, input, this.phase)) this.showOwnShot(this.pred);
    }
    this.transport.sendState(encodeInputs({ ts: Math.max(0, now), inputs: this.pending.slice(-REDUNDANCY) }));
  }

  private showOwnShot(p: PlayerState): void {
    const s = this.latest!;
    const targets: Target[] = [];
    if (p.weapon !== LAUNCHER) this.playersAt(this.renderTick()).forEach((q, i) => { if (q.alive && hostile(s, i, this.slot)) targets.push({ slot: i, box: hitBox(q.x, q.y, q.z) }); });
    const ends = traceShot(p, this.rnd, targets, this.arena).map((t) => t.end);
    this.events.push({ k: 'shot', p: this.slot, w: p.weapon, o: eyeOf(p), ends });
  }

  /** True while the match may advance. */
  private checkLink(): boolean {
    const s = this.status;
    if (s.link === 'waiting') {
      // Connected, but the host never answered the hello.
      if (!this.linked || this.now - this.heard > WELCOME_MS) { this.finish('timeout'); return false; }
      return true;
    }
    const hostPaused = this.latest?.paused ?? false;
    const quiet = this.now - this.heard >= SILENCE_MS;
    if (this.linked && !this.hostAway && !this.selfAway && !quiet) {
      if (hostPaused) {
        // The host has not noticed yet that we are here; any packet will tell it.
        this.transport.sendState(encodeInputs({ ts: this.now, inputs: [] }));
        return false;
      }
      if (s.link === 'reconnecting') { s.link = 'connected'; this.pending = []; }
      return true;
    }
    if (this.phase === 'over' && !this.linked) { this.finish('left'); return false; }
    if (s.link !== 'reconnecting') { s.link = 'reconnecting'; s.deadline = this.now + RECONNECT_MS; }
    if (this.now >= s.deadline) { this.finish(this.selfAway ? 'away' : 'timeout'); return false; }
    if (this.linked && !this.selfAway) this.transport.sendState(encodeInputs({ ts: this.now, inputs: [] }));
    if (!this.linked && !this.selfAway) this.redial();
    return false;
  }

  private redial(): void {
    if (!this.opts.redial || this.dialing || this.now < this.redialAt) return;
    this.dialing = true;
    this.redialAt = this.now + REDIAL_MS;
    this.opts.redial().then(
      (t) => { this.dialing = false; if (this.status.link === 'ended') t.close(); else { this.heard = this.now; this.attach(t); } },
      () => { this.dialing = false; },
    );
  }

  private finish(reason: EndReason): void {
    if (this.status.link === 'ended') return;
    this.status.link = 'ended';
    this.status.end = reason;
    this.leave();
  }

  private leave(): void {
    const t = this.transport;
    if (!t.open) return;
    t.sendEvent(encodeMessage({ t: 'bye' }));
    setTimeout(() => { t.close(); }, 300);
  }

  /** The host tick currently being drawn for everyone else. */
  private renderTick(): number { return this.clock === null ? 0 : this.clock + this.now * TICKS_PER_MS - INTERP_TICKS; }

  /** Everyone at host tick `t`. Our own entry is stale: callers replace or skip it. */
  private playersAt(t: number): PlayerState[] {
    let a: Snapshot | null = null;
    let b: Snapshot | null = null;
    for (const s of this.snaps) {
      if (s.tick <= t) a = s;
      else { b = s; break; }
    }
    if (!a) return b ? [...b.players] : [];
    const [from, to] = [a, b];
    // Out of data: carry on briefly along the last velocity.
    const ahead = from.paused ? 0 : Math.min(4, t - from.tick) / TICK_RATE;
    const f = to ? (t - from.tick) / (to.tick - from.tick) : 0;
    return from.players.map((p, i) => {
      if (!p.alive) return p;
      if (!to) return { ...p, x: p.x + p.vx * ahead, z: p.z + p.vz * ahead };
      const q = to.players[i];
      if (!q?.alive || Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) > 3) return p;
      return { ...p, x: lerp(p.x, q.x, f), y: lerp(p.y, q.y, f), z: lerp(p.z, q.z, f), yaw: lerpAngle(p.yaw, q.yaw, f), pitch: lerp(p.pitch, q.pitch, f) };
    });
  }

  view(alpha: number): View | null {
    const s = this.latest;
    if (!s || !this.pred || !this.prevPred) return null;
    const a = this.prevPred;
    const b = this.pred;
    const o = this.offset;
    const live = this.status.link === 'connected' && !s.paused;
    const t = this.renderTick() + (live ? alpha : 0);
    const self = { ...b, x: lerp(a.x, b.x, alpha) + o[0], y: lerp(a.y, b.y, alpha) + o[1], z: lerp(a.z, b.z, alpha) + o[2] };
    const players = this.playersAt(t);
    players[this.slot] = self;
    // Rockets are drawn at the host's present for our own, and in the others' timeline for theirs.
    const lead = (owner: number): number => (live ? Math.max(-8, Math.min(20, t + (owner === this.slot ? INTERP_TICKS : 0) - s.tick)) / TICK_RATE : 0);
    return {
      slot: this.slot, self, players, team: s.team, scores: s.scores, rules: s.rules, map: s.map, arena: this.arena,
      projectiles: s.projectiles.map((q) => { const dt = lead(q.owner); return { ...q, x: q.x + q.vx * dt, y: q.y + q.vy * dt, z: q.z + q.vz * dt }; }),
      pickups: s.pickups, phase: s.phase, phaseTicks: s.phaseTicks, winner: s.winner,
    };
  }

  takeEvents(): SimEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  requestRematch(): void {
    if (this.phase !== 'over' || this.status.rematch.self) return;
    this.status.rematch.self = true;
    this.transport.sendEvent(encodeMessage({ t: 'rematch' }));
  }

  switchTeam(): void { if (this.linked) this.transport.sendEvent(encodeMessage({ t: 'team' })); }

  setAway(away: boolean, now: number): void {
    this.now = now;
    if (this.status.link === 'ended') return;
    this.selfAway = away;
    if (this.linked) this.transport.sendEvent(encodeMessage({ t: away ? 'away' : 'back' }));
    if (away) this.checkLink();
    else if (this.status.link === 'reconnecting' && now >= this.status.deadline) this.finish('away');
    else this.heard = now;
  }

  dispose(): void {
    if (this.status.link !== 'ended') { this.status.link = 'ended'; this.leave(); }
  }

  /** Latest authoritative copy, for tests. */
  get confirmed(): PlayerState | null { return this.latest?.players[this.slot] ?? null; }
  get idle(): PlayerInput { return neutralInput(this.pred?.yaw, this.pred?.pitch, this.pred?.weapon); }
}
