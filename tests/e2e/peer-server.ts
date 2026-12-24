import type { Server } from 'node:http';
import { PeerServer } from 'peer';

export const PEER_PORT = 9017;
/** A private PeerJS broker for the duration of the run, so tests never touch the public one. */
export default async function setup(): Promise<() => Promise<void>> {
  const server = await new Promise<Server>((ok) => { PeerServer({ port: PEER_PORT, path: '/', host: '127.0.0.1' }, (s) => { ok(s as unknown as Server); }); });
  return async () => { server.closeAllConnections(); await new Promise<void>((ok) => { server.close(() => { ok(); }); setTimeout(ok, 1000); }); };
}
