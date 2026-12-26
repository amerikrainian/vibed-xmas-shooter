import { Peer, type DataConnection } from 'peerjs';
import { randomRoom, validFriendCode, validRoom } from './codes';
import type { NetConfig } from './config';
import { Inbox, type Transport, type TransportHandlers } from './transport';

const PREFIX = 'arena1v1-';
const CONNECT_TIMEOUT = 15_000;
/** Both ends open this channel themselves with the same number, so no extra signalling is needed. */
const STATE_CHANNEL = { negotiated: true, id: 64, ordered: false, maxRetransmits: 0 } as const;
const MAX_BUFFERED = 32_768;

export type NetErrorCode = 'invalid-room' | 'room-not-found' | 'taken' | 'broker' | 'blocked' | 'unsupported';
export class NetError extends Error {
  constructor(readonly code: NetErrorCode) { super(code); }
}

export class PeerTransport implements Transport {
  private readonly inbox = new Inbox();
  private readonly state: RTCDataChannel;
  private done = false;
  readonly ready: Promise<void>;

  constructor(private readonly conn: DataConnection) {
    const pc = conn.peerConnection;
    // PeerJS only sets `ordered`, which still retransmits. This channel really does not.
    this.state = pc.createDataChannel('state', STATE_CHANNEL);
    this.state.onmessage = (e): void => { this.inbox.state(e.data); };
    conn.on('data', (d) => { this.inbox.event(d); });
    conn.on('close', () => { this.fail('closed'); });
    conn.on('error', () => { this.fail('error'); });
    pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'failed') this.fail('failed'); });
    this.ready = Promise.all([
      new Promise<void>((ok) => { if (conn.open) ok(); else conn.on('open', () => { ok(); }); }),
      new Promise<void>((ok) => { if (this.state.readyState === 'open') ok(); else this.state.onopen = (): void => { ok(); }; }),
    ]).then(() => undefined);
  }
  get open(): boolean { return !this.done && this.conn.open; }
  bind(h: TransportHandlers): void { this.inbox.bind(h); }
  sendState(d: string): void { if (!this.done && this.state.readyState === 'open' && this.state.bufferedAmount < MAX_BUFFERED) this.state.send(d); }
  sendEvent(d: string): void { if (this.open) void this.conn.send(d); }
  close(): void { this.fail('closed'); }
  private fail(reason: string): void {
    if (this.done) return;
    this.done = true;
    this.inbox.close(reason);
    this.conn.close();
  }
}

const options = (c: NetConfig): ConstructorParameters<typeof Peer>[1] => ({ ...c.peerServer, config: { iceServers: c.iceServers }, debug: 0 });

const toNetError = (e: { type: string }): NetError =>
  new NetError(e.type === 'peer-unavailable' ? 'room-not-found' : e.type === 'unavailable-id' ? 'taken' : e.type === 'browser-incompatible' ? 'unsupported' : e.type === 'webrtc' ? 'blocked' : 'broker');

function openPeer(id: string | null, c: NetConfig, token?: string): Promise<Peer> {
  return new Promise((ok, no) => {
    const p = id === null ? new Peer(options(c)!) : new Peer(id, { ...options(c), ...(token === undefined ? {} : { token }) });
    const timer = setTimeout(() => { p.destroy(); no(new NetError('broker')); }, CONNECT_TIMEOUT);
    p.once('open', () => { clearTimeout(timer); ok(p); });
    p.once('error', (e) => { clearTimeout(timer); p.destroy(); no(toNetError(e)); });
  });
}

export interface Room { code: string; close(): void }

/** Short codes do collide now and then. */
async function openAnyRoom(c: NetConfig): Promise<[string, Peer]> {
  for (let left = 5; ; left--) {
    const code = randomRoom();
    try { return [code, await openPeer(PREFIX + code, c)]; } catch (e) { if (left <= 1 || !(e instanceof NetError && e.code === 'taken')) throw e; }
  }
}

/**
 * Opens a room and hands over every connection that is made to it. Fails with 'taken' if somebody else has the room `own`
 * names; the same `token` gets it back from an earlier connection of ours that the broker has not given up yet.
 */
export async function createRoom(c: NetConfig, onPeer: (t: Transport) => void, own?: { code: string; token: string }): Promise<Room> {
  const [code, peer] = own ? [own.code, await openPeer(PREFIX + own.code, c, own.token)] : await openAnyRoom(c);
  peer.on('connection', (conn) => {
    const t = new PeerTransport(conn);
    const timer = setTimeout(() => { t.close(); }, CONNECT_TIMEOUT);
    void t.ready.then(() => { clearTimeout(timer); onPeer(t); });
  });
  // Losing the broker does not affect a running match, but joining (and rejoining) needs it back.
  let closed = false;
  peer.on('disconnected', () => { setTimeout(() => { if (!closed && !peer.destroyed && peer.disconnected) peer.reconnect(); }, 2000); });
  peer.on('error', () => undefined);
  return { code, close: () => { closed = true; peer.destroy(); } };
}

/** Dials a room. The same dialler is reused to reconnect. */
export class Dialler {
  private peer: Peer | null = null;
  private closed = false;
  constructor(private readonly config: NetConfig, private readonly code: string) {}

  async dial(): Promise<Transport> {
    if (!validRoom(this.code) && !validFriendCode(this.code)) throw new NetError('invalid-room');
    if (this.closed) throw new NetError('broker');
    if (!this.peer || this.peer.destroyed || this.peer.disconnected) {
      this.peer?.destroy();
      this.peer = await openPeer(null, this.config);
    }
    const peer = this.peer;
    return new Promise((ok, no) => {
      const conn = peer.connect(PREFIX + this.code, { reliable: true, serialization: 'raw' });
      const t = new PeerTransport(conn);
      const stop = (e: NetError): void => { cleanup(); t.close(); no(e); };
      const onError = (e: { type: string }): void => { stop(toNetError(e)); };
      const onLost = (): void => { stop(new NetError('blocked')); };
      const timer = setTimeout(onLost, CONNECT_TIMEOUT);
      const cleanup = (): void => { clearTimeout(timer); peer.off('error', onError); conn.off('error', onLost); };
      peer.on('error', onError);
      conn.on('error', onLost);
      t.ready.then(() => { cleanup(); ok(t); }, onLost);
    });
  }
  close(): void { this.closed = true; this.peer?.destroy(); }
}
