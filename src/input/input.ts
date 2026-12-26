import { MAX_PITCH, type WeaponId } from '../sim/constants';
import { clamp, wrapAngle } from '../sim/math';
import type { PlayerInput } from '../sim/types';
import type { Settings } from '../settings';
import { closeness, friction, pull, type AimTarget } from './aimAssist';

export type Device = 'touch' | 'desktop';
const MOUSE_RAD = 0.0022;
const TOUCH_RAD = 0.0062;
const KEY_TURN = 2.4;
const STICK_RADIUS = 56;
const STICK_DEAD = 0.14;

type Role = 'move' | 'look' | 'fire' | 'button';
interface Finger { role: Role; x: number; y: number; ox: number; oy: number; el: HTMLElement | null }

export interface InputHooks {
  onDevice(d: Device): void;
  onMenu(): void;
}

/** Turns mouse, keyboard and touch into one PlayerInput. The sim never learns which was used. */
export class Input {
  yaw = 0;
  pitch = 0;
  weapon: WeaponId = 0;
  device: Device = 'desktop';
  private active = false;
  private readonly keys = new Set<string>();
  private readonly fingers = new Map<number, Finger>();
  private mouseFire = false;
  private latch = { fire: false, jump: false, reload: false };
  private target: AimTarget | null = null;
  private readonly knob: HTMLElement;
  private readonly stick: HTMLElement;

  constructor(surface: HTMLElement, private readonly layer: HTMLElement, private readonly settings: Settings, private readonly hooks: InputHooks) {
    this.stick = layer.querySelector<HTMLElement>('#stick')!;
    this.knob = layer.querySelector<HTMLElement>('#knob')!;
    const o: AddEventListenerOptions = { passive: false };
    addEventListener('pointerdown', (e) => { this.setDevice(e.pointerType === 'touch' ? 'touch' : 'desktop'); }, { capture: true });
    addEventListener('keydown', (e) => { this.key(e, true); });
    addEventListener('keyup', (e) => { this.key(e, false); });
    addEventListener('blur', () => { this.release(); });
    layer.addEventListener('pointerdown', (e) => { this.down(e); }, o);
    layer.addEventListener('pointermove', (e) => { this.move(e); }, o);
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) layer.addEventListener(t, (e) => { this.up(e); }, o);
    // iOS still scrolls, zooms and selects from touch events unless these are refused.
    for (const t of ['touchstart', 'touchmove', 'touchend', 'gesturestart', 'contextmenu', 'selectstart', 'dblclick']) surface.addEventListener(t, (e) => { if (this.active) e.preventDefault(); }, o);
    surface.addEventListener('wheel', (e) => {
      if (!this.active) return;
      e.preventDefault();
      if (e.deltaY !== 0) this.cycle(e.deltaY > 0 ? 1 : -1);
    }, o);
    addEventListener('mousemove', (e) => {
      if (!this.active || this.device !== 'desktop') return;
      this.look(e.movementX * MOUSE_RAD * this.settings.mouse, e.movementY * MOUSE_RAD * this.settings.mouse);
    });
  }

  setActive(on: boolean): void {
    this.active = on;
    if (!on) this.release();
  }

  private release(): void {
    this.keys.clear();
    for (const f of this.fingers.values()) f.el?.classList.remove('held');
    this.fingers.clear();
    this.mouseFire = false;
    this.latch = { fire: false, jump: false, reload: false };
    this.restStick();
  }

  private setDevice(d: Device): void {
    if (d === this.device) return;
    this.device = d;
    this.release();
    this.hooks.onDevice(d);
  }

  /** Asks for pointer lock where it exists. Without it the mouse still aims while it is over the page. */
  capture(): void {
    if (this.device !== 'desktop' || document.pointerLockElement || typeof this.layer.requestPointerLock !== 'function') return;
    try {
      const r = this.layer.requestPointerLock() as unknown;
      if (r instanceof Promise) r.catch(() => undefined);
    } catch { /* not available: carry on unlocked */ }
  }

  private look(dx: number, dy: number): void {
    this.yaw = wrapAngle(this.yaw - dx);
    this.pitch = clamp(this.pitch - (this.settings.invertY ? -dy : dy), -MAX_PITCH, MAX_PITCH);
  }

  private cycle(d: 1 | -1): void { this.weapon = ((this.weapon + d + 3) % 3) as WeaponId; }

  // --- keyboard ---
  private key(e: KeyboardEvent, down: boolean): void {
    if (down && !e.repeat && !['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) this.setDevice('desktop');
    if (!down) { this.keys.delete(e.code); return; }
    if (!this.active || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code === 'Escape') { e.preventDefault(); if (!e.repeat) this.hooks.onMenu(); return; }
    const game = /^(Key[WASDRQF]|Arrow\w+|Space|Digit[123]|Enter)$/.test(e.code);
    if (!game) return;
    e.preventDefault();
    this.keys.add(e.code);
    if (e.repeat) return;
    if (e.code === 'Space') this.latch.jump = true;
    if (e.code === 'KeyR') this.latch.reload = true;
    if (e.code === 'KeyF' || e.code === 'Enter') this.latch.fire = true;
    if (e.code === 'KeyQ') this.cycle(1);
    if (e.code.startsWith('Digit')) this.weapon = (Number(e.code.slice(5)) - 1) as WeaponId;
  }

  // --- pointers ---
  private down(e: PointerEvent): void {
    if (!this.active) return;
    e.preventDefault();
    if (e.pointerType !== 'touch') {
      if (e.button === 0) { this.mouseFire = true; this.latch.fire = true; this.capture(); }
      return;
    }
    const el = (e.target as Element).closest<HTMLElement>('[data-act]');
    const act = el?.dataset['act'];
    const role: Role = act === 'fire' ? 'fire' : act ? 'button' : e.clientX < innerWidth * 0.45 ? 'move' : 'look';
    if (role === 'move' && [...this.fingers.values()].some((f) => f.role === 'move')) return;
    this.fingers.set(e.pointerId, { role, x: e.clientX, y: e.clientY, ox: e.clientX, oy: e.clientY, el });
    try { this.layer.setPointerCapture(e.pointerId); } catch { /* the finger has already lifted */ }
    el?.classList.add('held');
    if (role === 'fire') this.latch.fire = true;
    if (act === 'jump') this.latch.jump = true;
    if (act === 'reload') this.latch.reload = true;
    if (act === 'weapon') this.cycle(1);
    if (act === 'menu') this.hooks.onMenu();
    if (role === 'move') {
      // Never draw it below its resting height. Movement is still measured from where the thumb landed.
      this.restStick();
      const lowest = this.stick.offsetTop;
      this.stick.style.left = `${e.clientX}px`;
      this.stick.style.top = `${Math.min(e.clientY, lowest)}px`;
      this.stick.classList.add('held');
    }
  }

  private move(e: PointerEvent): void {
    const f = this.fingers.get(e.pointerId);
    if (!f) return;
    e.preventDefault();
    if (f.role === 'look' || f.role === 'fire') {
      const k = TOUCH_RAD * this.settings.touch * friction(closeness(this, this.target, this.settings.aimAssist));
      this.look((e.clientX - f.x) * k, (e.clientY - f.y) * k);
    }
    f.x = e.clientX;
    f.y = e.clientY;
    if (f.role === 'move') {
      const s = this.stickVector(f);
      this.drawKnob(s.x * STICK_RADIUS, s.y * STICK_RADIUS);
    }
  }

  private up(e: PointerEvent): void {
    if (e.pointerType !== 'touch') { if (e.type !== 'lostpointercapture' && e.button === 0) this.mouseFire = false; return; }
    const f = this.fingers.get(e.pointerId);
    if (!f) return;
    this.fingers.delete(e.pointerId);
    f.el?.classList.remove('held');
    if (f.role === 'move') this.restStick();
  }

  /** Puts the stick back where the style sheet has it. */
  private restStick(): void {
    this.stick.classList.remove('held');
    this.stick.style.left = this.stick.style.top = '';
    this.drawKnob(0, 0);
  }
  private drawKnob(x: number, y: number): void { this.knob.style.transform = `translate(${x}px, ${y}px)`; }
  private stickVector(f: Finger): { x: number; y: number } {
    const x = (f.x - f.ox) / STICK_RADIUS;
    const y = (f.y - f.oy) / STICK_RADIUS;
    const l = Math.max(1, Math.hypot(x, y));
    return { x: x / l, y: y / l };
  }

  /** Once per drawn frame: keyboard turning and the touch aim pull. */
  frame(dt: number, target: AimTarget | null): void {
    this.target = this.device === 'touch' ? target : null;
    if (!this.active) return;
    const k = (c: string): number => (this.keys.has(c) ? 1 : 0);
    const turn = k('ArrowRight') - k('ArrowLeft');
    const tilt = k('ArrowDown') - k('ArrowUp');
    if (turn || tilt) this.look(turn * KEY_TURN * dt * this.settings.mouse, (this.settings.invertY ? -1 : 1) * tilt * KEY_TURN * 0.6 * dt * this.settings.mouse);
    // Only help someone who is actually playing with their thumbs right now.
    if (this.target && this.fingers.size > 0) {
      const c = closeness(this, this.target, this.settings.aimAssist);
      if (c > 0) ({ yaw: this.yaw, pitch: this.pitch } = pull(this, this.target, c, dt));
    }
  }

  /** Once per sim tick. Taps shorter than a tick are latched, so none are lost. */
  sample(): PlayerInput {
    const has = (...c: string[]): boolean => c.some((x) => this.keys.has(x));
    let fwd = (has('KeyW') ? 1 : 0) - (has('KeyS') ? 1 : 0);
    let right = (has('KeyD') ? 1 : 0) - (has('KeyA') ? 1 : 0);
    let fire = this.latch.fire || this.mouseFire || has('KeyF', 'Enter');
    let jump = this.latch.jump || has('Space');
    for (const f of this.fingers.values()) {
      if (f.role === 'move') {
        const s = this.stickVector(f);
        const l = Math.hypot(s.x, s.y);
        if (l > STICK_DEAD) {
          const g = (l - STICK_DEAD) / (1 - STICK_DEAD) / l;
          fwd = -s.y * g;
          right = s.x * g;
        }
      }
      if (f.role === 'fire') fire = true;
      if (f.el?.dataset['act'] === 'jump') jump = true;
    }
    const out: PlayerInput = { fwd, right, yaw: this.yaw, pitch: this.pitch, fire, jump, reload: this.latch.reload, weapon: this.weapon };
    this.latch = { fire: false, jump: false, reload: false };
    if (!this.active) return { ...out, fwd: 0, right: 0, fire: false, jump: false, reload: false };
    return out;
  }
}
