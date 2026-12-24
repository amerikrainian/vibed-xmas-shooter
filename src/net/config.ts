import type { PeerOptions } from 'peerjs';

export interface NetConfig {
  /** Empty means the public PeerJS broker. Otherwise host, port, path, key and secure, as PeerJS takes them. */
  peerServer: Pick<PeerOptions, 'host' | 'port' | 'path' | 'key' | 'secure'>;
  iceServers: RTCIceServer[];
}
const FALLBACK: NetConfig = { peerServer: {}, iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

/** Reads config.json next to index.html, so a broker or TURN server can be set on a deployed site without a rebuild. */
export async function loadNetConfig(): Promise<NetConfig> {
  try {
    const r = await fetch(`${import.meta.env.BASE_URL}config.json`, { cache: 'no-cache' });
    if (!r.ok) return FALLBACK;
    const c = (await r.json()) as Partial<NetConfig>;
    return { peerServer: c.peerServer ?? {}, iceServers: Array.isArray(c.iceServers) ? c.iceServers : FALLBACK.iceServers };
  } catch {
    return FALLBACK;
  }
}
