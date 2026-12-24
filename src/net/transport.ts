export interface TransportHandlers {
  /** Unordered, may be lost or arrive late. */
  state(data: unknown): void;
  /** Ordered and reliable. */
  event(data: unknown): void;
  closed(reason: string): void;
}

/** A link to exactly one peer. Payloads are untrusted until `protocol.ts` has parsed them. */
export interface Transport {
  readonly open: boolean;
  bind(handlers: TransportHandlers): void;
  sendState(data: string): void;
  sendEvent(data: string): void;
  close(): void;
}

/** Delivers to handlers, holding events back until someone has bound. */
export class Inbox {
  private handlers: TransportHandlers | null = null;
  private waiting: unknown[] = [];
  private closedWith: string | null = null;

  bind(h: TransportHandlers): void {
    this.handlers = h;
    const held = this.waiting;
    this.waiting = [];
    for (const e of held) h.event(e);
    if (this.closedWith !== null) h.closed(this.closedWith);
  }
  state(d: unknown): void { this.handlers?.state(d); }
  event(d: unknown): void {
    if (this.handlers) this.handlers.event(d);
    else if (this.waiting.length < 32) this.waiting.push(d);
  }
  close(reason: string): void {
    if (this.closedWith !== null) return;
    this.closedWith = reason;
    this.handlers?.closed(reason);
  }
}
