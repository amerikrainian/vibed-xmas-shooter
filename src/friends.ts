import { randomCode, validFriendCode } from './net/codes';
import { cleanName, type Pairing } from './net/session';

/** Someone we have played a duel with. Both devices keep the same `code` and meet in the room it names. */
export interface Friend { id: string; code: string; name: string; at: number }
interface Saved { id: string; secret: string; list: Friend[] }
const KEY = 'arena-friends-v1';
export const MAX_FRIENDS = 8;

/** Remembers past opponents on this device, latest first. Nothing about them is kept anywhere else. */
export class Friends {
  private data: Saved;
  constructor(private readonly store: Pick<Storage, 'getItem' | 'setItem'>) { this.data = this.load(); }

  get list(): readonly Friend[] { return this.data.list; }
  /** Lets this device take its own room back from the broker when an earlier connection has not timed out yet. */
  get secret(): string { return this.data.secret; }

  private load(): Saved {
    const text = (v: unknown): string => (typeof v === 'string' ? v : '');
    const code = (v: unknown): string => (validFriendCode(text(v)) ? text(v) : '');
    let raw: Partial<Record<keyof Saved, unknown>> = {};
    try { raw = (JSON.parse(this.store.getItem(KEY) ?? '{}') ?? {}) as typeof raw; } catch { /* private mode or damaged data: start afresh */ }
    const list = (Array.isArray(raw.list) ? (raw.list as unknown[]) : []).flatMap((v): Friend[] => {
      const f = (v ?? {}) as Partial<Record<keyof Friend, unknown>>;
      return code(f.id) && code(f.code) ? [{ id: code(f.id), code: code(f.code), name: cleanName(text(f.name)), at: Number(f.at) || 0 }] : [];
    });
    return { id: code(raw.id) || randomCode(), secret: code(raw.secret) || randomCode(), list: list.slice(0, MAX_FRIENDS) };
  }
  private save(): void { try { this.store.setItem(KEY, JSON.stringify(this.data)); } catch { /* not worth interrupting play for */ } }

  keep(id: string, code: string, name: string, at = Date.now()): void {
    if (id === this.data.id) return;
    this.data.list = [{ id, code, name, at }, ...this.data.list.filter((f) => f.id !== id && f.code !== code)].slice(0, MAX_FRIENDS);
    this.save();
  }
  forget(id: string): void {
    this.data.list = this.data.list.filter((f) => f.id !== id);
    this.save();
  }
  /** What a session needs to remember its opponent. `friend` is given when meeting one again. */
  pairing(friend?: Friend): Pairing {
    return { id: this.data.id, makeCode: () => friend?.code ?? randomCode(), keep: (id, code, name) => { this.keep(id, code, name); } };
  }
}
/** People without a name are told apart by when we last played. */
export const friendName = (f: Friend): string => f.name || `unnamed friend from ${new Date(f.at).toLocaleDateString('en', { day: 'numeric', month: 'long' })}`;
