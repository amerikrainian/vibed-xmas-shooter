import { expect, type Page } from '@playwright/test';
import type { PlayerInput } from '../../src/sim/types';
import type { Seat, SessionStatus, View } from '../../src/net/session';
import { PEER_PORT } from './peer-server';

export interface State {
  screen: string | null; view: View | null; status: SessionStatus | null; roster: readonly Seat[]; look: { yaw: number; pitch: number }; weapon: number;
  device: string; quality: string; missing: string[]; audio: boolean; calls: number; triangles: number;
}
export interface Arena {
  state(): State;
  advise(level?: string): PlayerInput | null;
  setSpeed(n: number): void;
  settings: { touch: number; mouse: number };
  renderer: { gl: { forceContextLoss(): void; forceContextRestore(): void } };
}
declare global { interface Window { __arena: Arena; __stopDriver?: () => void } }

/** On the hand-made level unless told otherwise, so that tests know where things are. Opens the game with the local broker and low quality, and fails the test on page errors or missing files. */
export async function open(page: Page, hash = '', broker = PEER_PORT, map: number | null = 0): Promise<string[]> {
  const bad: string[] = [];
  page.on('pageerror', (e) => bad.push(e.message));
  page.on('response', (r) => { if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`); });
  await page.route('**/config.json', (r) => r.fulfill({ json: { peerServer: { host: '127.0.0.1', port: broker, path: '/', secure: false }, iceServers: [] } }));
  await page.addInitScript(() => { if (!localStorage.getItem('arena-settings-v1')) localStorage.setItem('arena-settings-v1', JSON.stringify({ quality: 'low', difficulty: 'easy', volume: 0.1 })); });
  await page.goto(`./?debug${map === null ? '' : `&map=${map}`}${hash}`);
  await page.waitForFunction(() => '__arena' in window);
  return bad;
}
export const state = (page: Page): Promise<State> => page.evaluate(() => window.__arena.state());
export const shown = (page: Page, screen: string): Promise<void> => expect(page.locator(`[data-screen=${screen}]`)).toBeVisible({ timeout: 20_000 });
export const playing = (page: Page): Promise<unknown> => page.waitForFunction(() => window.__arena.state().view?.phase === 'playing', null, { timeout: 25_000 });

/** Plays by dispatching DOM input events, following the debug hook's advice. Runs inside the page, once per frame. */
export const drive = (page: Page, how: 'touch' | 'desktop', level = 'hard'): Promise<void> => page.evaluate(({ how, level }) => {
  const layer = document.getElementById('controls')!;
  const held = new Set<string>();
  const key = (code: string, down: boolean): void => {
    if (held.has(code) === down) return;
    if (down) held.add(code); else held.delete(code);
    dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, key: code, bubbles: true, cancelable: true }));
  };
  const fingers = new Map<number, { x: number; y: number }>();
  const touch = (type: string, id: number, x: number, y: number): void => {
    const target = type === 'pointerdown' ? document.elementFromPoint(x, y) ?? layer : layer;
    target.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true }));
    if (type === 'pointerup') fingers.delete(id); else fingers.set(id, { x, y });
  };
  const button = (act: string): [number, number] => { const r = document.querySelector(`[data-act=${act}]`)!.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  let frame = 0;
  let run = true;
  window.__stopDriver = (): void => { run = false; for (const c of [...held]) key(c, false); for (const [id, f] of [...fingers]) touch('pointerup', id, f.x, f.y); };
  const step = (): void => {
    if (!run) return;
    requestAnimationFrame(step);
    frame++;
    const s = window.__arena.state();
    const a = window.__arena.advise(level);
    if (!a || !s.view || s.screen !== null || s.view.phase !== 'playing') return;
    const wrap = (r: number): number => Math.atan2(Math.sin(r), Math.cos(r));
    const dyaw = wrap(a.yaw - s.look.yaw);
    const dpitch = a.pitch - s.look.pitch;
    if (how === 'desktop') {
      key('KeyW', a.fwd > 0.3); key('KeyS', a.fwd < -0.3); key('KeyD', a.right > 0.3); key('KeyA', a.right < -0.3);
      key('Space', a.jump); key('KeyR', a.reload); key('KeyF', a.fire);
      if (a.weapon !== s.weapon && frame % 5 === 0) { key(`Digit${a.weapon + 1}`, true); key(`Digit${a.weapon + 1}`, false); }
      const k = 0.0022 * window.__arena.settings.mouse;
      dispatchEvent(new MouseEvent('mousemove', { movementX: -dyaw / k, movementY: -dpitch / k, bubbles: true }));
      return;
    }
    // Finger 11 moves, 12 looks, 13 fires, 14 taps buttons: up to three are down at once in normal play.
    const home = { x: innerWidth * 0.18, y: innerHeight * 0.65 };
    if (!fingers.has(11)) touch('pointerdown', 11, home.x, home.y);
    const len = Math.hypot(a.fwd, a.right);
    const l = len < 0.05 ? 0 : (0.14 + 0.86 * Math.min(1, len)) * 56;
    touch('pointermove', 11, home.x + (len ? (a.right / len) * l : 0), home.y - (len ? (a.fwd / len) * l : 0));
    const k = 0.0062 * window.__arena.settings.touch;
    const from = fingers.get(12);
    const lx = innerWidth * 0.62;
    const ly = innerHeight * 0.3;
    if (!from) touch('pointerdown', 12, lx, ly);
    else if (Math.abs(from.x - lx) > 120 || Math.abs(from.y - ly) > 70) touch('pointerup', 12, from.x, from.y);
    else touch('pointermove', 12, from.x - dyaw / k, from.y - dpitch / k);
    if (a.fire && !fingers.has(13)) touch('pointerdown', 13, ...button('fire'));
    if (!a.fire && fingers.has(13)) touch('pointerup', 13, ...button('fire'));
    const tap = a.jump ? 'jump' : a.reload ? 'reload' : a.weapon !== s.weapon && frame % 5 === 0 ? 'weapon' : null;
    if (tap) { touch('pointerdown', 14, ...button(tap)); touch('pointerup', 14, ...button(tap)); }
  };
  step();
}, { how, level });

/** Fast-forwards a bot match to its end and checks the result screen. */
export async function finishMatch(page: Page, speed: number): Promise<State> {
  await page.evaluate((n) => { window.__arena.setSpeed(n); }, speed);
  await page.waitForFunction(() => window.__arena.state().view?.phase === 'over', null, { timeout: 75_000 });
  await shown(page, 'over');
  const s = await state(page);
  expect(Math.max(...s.view!.scores)).toBe(s.view!.rules.limit);
  // Our own input must have achieved something.
  expect(s.view!.self.kills).toBeGreaterThan(0);
  return s;
}
