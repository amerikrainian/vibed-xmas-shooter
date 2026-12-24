import { ARENA, canSee, supportBelow } from '../sim/arena';
import { DT, EYE_HEIGHT, WEAPONS } from '../sim/constants';
import { anglesTo } from '../sim/math';
import { eyeOf } from '../sim/world';
import type { SimEvent } from '../sim/types';
import type { Session, View } from '../net/session';
import type { Audio, SoundName } from '../audio/audio';
import type { AimTarget } from '../input/aimAssist';
import type { Input } from '../input/input';
import type { Renderer } from '../render/renderer';
import type { Hud } from '../ui/hud';

const MAX_CATCHUP = 15;
const WEAPON_SOUND: readonly SoundName[] = ['rifle', 'shotgun', 'launcher'];

export interface GameHooks { event(e: SimEvent, v: View): void }

/** Steps the running session at a fixed rate, whatever the display does, and shows the result. */
export class Game {
  session: Session | null = null;
  view: View | null = null;
  /** Extra sim steps per real tick. Only the debug hook changes it, and only for bot matches. */
  speed = 1;
  private debt = 0;
  private walked = { self: 0, foe: 0 };
  private was: View | null = null;
  private lastCount = 0;
  private dry = 0;

  constructor(readonly input: Input, readonly renderer: Renderer, readonly audio: Audio, readonly hud: Hud, private readonly hooks: GameHooks) {}

  start(s: Session): void {
    this.session = s;
    this.view = this.was = null;
    this.debt = 0;
    this.input.weapon = 0;
    this.hud.reset();
    this.renderer.effects.clear();
  }
  stop(): void {
    this.session?.dispose();
    this.session = null;
    this.view = this.was = null;
    this.speed = 1;
  }

  frame(dt: number): void {
    const s = this.session;
    this.input.frame(dt, this.aimTarget());
    if (s) {
      this.debt = Math.min(this.debt + dt * this.speed, MAX_CATCHUP * DT * this.speed);
      while (this.debt >= DT) {
        this.debt -= DT;
        s.tick(this.input.sample(), Date.now());
        // Spawns set the view direction, so they must be handled before the next input is taken.
        this.view = s.view(1);
        for (const e of s.takeEvents()) this.onEvent(e);
      }
      this.view = s.view(this.debt / DT);
      if (this.view) {
        this.motionSounds(this.view, dt);
        this.hud.update(this.view, s.status);
        const p = this.view.self;
        this.audio.listen(p.x, p.y + EYE_HEIGHT, p.z, this.input.yaw);
        this.was = this.view;
      }
    }
    this.renderer.draw(this.view, this.input, dt);
  }

  private aimTarget(): AimTarget | null {
    const v = this.view;
    if (!v?.self.alive || !v.foe.alive || v.phase !== 'playing') return null;
    const eye = eyeOf(v.self);
    const chest: [number, number, number] = [v.foe.x, v.foe.y + 1, v.foe.z];
    if (!canSee(ARENA, eye, chest)) return null;
    const [dx, dy, dz] = [chest[0] - eye[0], chest[1] - eye[1], chest[2] - eye[2]];
    return { ...anglesTo(dx, dy, dz), distance: Math.hypot(dx, dy, dz) };
  }

  private onEvent(e: SimEvent): void {
    const v = this.view;
    if (!v) return;
    const me = v.slot;
    const foeAt = { x: v.foe.x, y: v.foe.y + 1, z: v.foe.z };
    switch (e.k) {
      case 'spawn':
        if (e.p === me) { this.input.yaw = e.yaw; this.input.pitch = 0; }
        break;
      case 'shot': {
        const mine = e.p === me;
        const p = mine ? this.input : v.foe;
        this.renderer.shot(e.p, mine, e.w, e.o, e.ends, p.yaw, p.pitch);
        this.audio.play(WEAPON_SOUND[e.w]!, mine ? 0.45 : 0.9, mine ? undefined : { x: e.o[0], y: e.o[1], z: e.o[2] });
        break;
      }
      case 'hit':
        if (e.t === me) {
          const { yaw } = anglesTo(e.x - v.self.x, 0, e.z - v.self.z);
          this.hud.hurt(e.d, this.input.yaw - yaw);
          this.audio.play('hurt', 0.8);
        } else { this.hud.hit(false); this.audio.play('hit', 0.7); }
        break;
      case 'kill': {
        const mine = e.t !== me;
        if (mine) { this.hud.hit(true); this.audio.play('kill', 0.7); } else this.audio.play('death', 1);
        const own = e.p === e.t;
        const text = own ? (e.t === me ? 'You blew yourself up' : `${this.hud.foeName} blew themselves up`)
          : mine ? `You took down ${this.hud.foeName} with the ${WEAPONS[e.w].name}` : `${this.hud.foeName} took you down with the ${WEAPONS[e.w].name}`;
        this.hud.feed(text);
        break;
      }
      case 'pickup': {
        const s = ARENA.pickups[e.i]!;
        this.audio.play(s.kind, e.p === me ? 0.6 : 0.5, e.p === me ? undefined : foeAt);
        if (e.p === me) this.hud.feed(s.kind === 'health' ? 'Gingerbread: +40 health' : 'Ammo');
        break;
      }
      case 'boom':
        this.renderer.boom(e.at);
        this.audio.play('explosion', 1, { x: e.at[0], y: e.at[1], z: e.at[2] });
        break;
      case 'end': this.audio.play(e.winner === me ? 'win' : 'lose', 0.9); break;
      case 'start': this.lastCount = 0; this.renderer.effects.clear(); break;
    }
    this.hooks.event(e, v);
  }

  /** Footsteps, landings, reloads and the countdown are derived from the view, so they need no network traffic. */
  private motionSounds(v: View, dt: number): void {
    const was = this.was;
    if (v.phase === 'countdown') {
      const n = Math.ceil(v.phaseTicks / 60);
      if (n !== this.lastCount) { this.lastCount = n; this.audio.play('count', 0.6); }
    } else if (this.lastCount > 0) { this.lastCount = 0; this.audio.play('go', 0.5); }
    if (!was || v.phase !== 'playing') return;
    for (const who of ['self', 'foe'] as const) {
      const p = v[who];
      const o = was[who];
      if (!p.alive || !o.alive) continue;
      const at = who === 'foe' ? { x: p.x, y: p.y, z: p.z } : undefined;
      const wood = supportBelow(ARENA, p.x, p.z, p.y + 0.01) > 0;
      if (p.grounded) this.walked[who] += Math.hypot(p.vx, p.vz) * dt;
      if (this.walked[who] > 2.3) {
        this.walked[who] = 0;
        const n = Math.floor(Math.random() * 4);
        this.audio.play(`${wood ? 'wood' : 'step'}${n}` as SoundName, who === 'foe' ? 1 : 0.22, at);
      }
      if (p.grounded && !o.grounded && o.vy < -4) this.audio.play('land', who === 'foe' ? 0.8 : 0.35, at);
      if (p.reload > 0 && o.reload === 0) this.audio.play('reload', who === 'foe' ? 0.6 : 0.5, at);
    }
    const p = v.self;
    this.dry -= dt;
    if (p.alive && p.mag[p.weapon] === 0 && p.reserve[p.weapon] === 0 && this.dry <= 0) { this.dry = 1.5; this.audio.play('empty', 0.5); }
  }
}
