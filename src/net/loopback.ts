import { rand } from '../sim/math';
import { Inbox, type Transport, type TransportHandlers } from './transport';

export interface LinkConditions { latency: number; jitter: number; loss: number }
interface Packet { at: number; order: number; to: LoopbackTransport; kind: 'state' | 'event'; data: string }

/** In-memory network driven by a virtual clock. Latency is one way, in milliseconds. */
export class LoopbackNetwork {
  now = 0;
  sent = 0;
  lost = 0;
  down = false;
  private packets: Packet[] = [];
  private order = 0;
  private readonly rnd: { rng: number };

  constructor(public conditions: LinkConditions, seed = 1) { this.rnd = { rng: seed }; }

  pair(): [LoopbackTransport, LoopbackTransport] {
    const a = new LoopbackTransport(this);
    const b = new LoopbackTransport(this);
    a.peer = b;
    b.peer = a;
    return [a, b];
  }

  post(to: LoopbackTransport, kind: 'state' | 'event', data: string): void {
    const { latency, jitter, loss } = this.conditions;
    const travel = (): number => latency + (rand(this.rnd) * 2 - 1) * jitter;
    this.sent++;
    let at = this.now + travel();
    if (kind === 'state') {
      if (this.down || rand(this.rnd) < loss) { this.lost++; return; }
    } else {
      // A reliable channel turns loss into delay, and holds later messages behind earlier ones.
      while (rand(this.rnd) < loss) at += latency * 2 + 50;
      at = Math.max(at, to.lastEventAt);
      to.lastEventAt = at;
    }
    this.packets.push({ at, order: this.order++, to, kind, data });
  }

  advance(ms: number): void {
    this.now += ms;
    if (this.down) return;
    const due = this.packets.filter((p) => p.at <= this.now).sort((a, b) => a.at - b.at || a.order - b.order);
    this.packets = this.packets.filter((p) => p.at > this.now);
    for (const p of due) if (p.to.open) p.to.inbox[p.kind](p.data);
  }
}

export class LoopbackTransport implements Transport {
  open = true;
  lastEventAt = 0;
  peer!: LoopbackTransport;
  readonly inbox = new Inbox();
  constructor(private readonly net: LoopbackNetwork) {}
  bind(h: TransportHandlers): void { this.inbox.bind(h); }
  sendState(data: string): void { if (this.open) this.net.post(this.peer, 'state', data); }
  sendEvent(data: string): void { if (this.open) this.net.post(this.peer, 'event', data); }
  close(): void { this.drop('closed'); }
  /** Cuts the link on both sides at once, as when the connection itself dies. */
  drop(reason: string): void {
    for (const t of [this as LoopbackTransport, this.peer]) {
      if (!t.open) continue;
      t.open = false;
      t.inbox.close(reason);
    }
  }
}
