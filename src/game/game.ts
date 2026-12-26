import { canSee, supportBelow, underRoof } from '../sim/arena';
import { DT, EYE_HEIGHT, WEAPONS } from '../sim/constants';
import { anglesTo, wrapAngle } from '../sim/math';
import { eyeOf, hostile } from '../sim/world';
import type { SimEvent, Slot } from '../sim/types';
import { nameOf, type Session, type View } from '../net/session';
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
  private walked: number[] = [];
  private was: View | null = null;
  private lastCount = 0;
  private dry = 0;

  constructor(readonly input: Input, readonly renderer: Renderer, readonly audio: Audio, readonly hud: Hud, private readonly hooks: GameHooks) {}

  start(s: Session): void {
    this.session = s;
    this.view = this.was = null;
    this.debt = 0;
    this.walked = [];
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
        // Until there is something to show, events wait: the first spawn still has to turn the view.
        if (this.view) for (const e of s.takeEvents()) this.onEvent(e);
      }
      this.view = s.view(this.debt / DT);
      if (this.view) {
        this.motionSounds(this.view, dt);
        this.hud.update(this.view, s.status, s.roster);
        const p = this.view.self;
        this.audio.listen(p.x, p.y + EYE_HEIGHT, p.z, this.input.yaw);
        this.was = this.view;
      }
    }
    this.renderer.draw(this.view, this.input, dt, s?.roster);
  }

  /** The visible enemy closest to the crosshair. */
  private aimTarget(): AimTarget | null {
    const v = this.view;
    if (!v?.self.alive || v.phase !== 'playing') return null;
    const eye = eyeOf(v.self);
    let best: AimTarget | null = null;
    let off = 0.6;
    v.players.forEach((p, i) => {
      if (!p.alive || !hostile(v, i, v.slot)) return;
      const [dx, dy, dz] = [p.x - eye[0], p.y + 1 - eye[1], p.z - eye[2]];
      const a = anglesTo(dx, dy, dz);
      const d = Math.hypot(wrapAngle(a.yaw - this.input.yaw), a.pitch - this.input.pitch);
      if (d >= off || !canSee(v.arena, eye, [p.x, p.y + 1, p.z])) return;
      off = d;
      best = { ...a, distance: Math.hypot(dx, dy, dz) };
    });
    return best;
  }

  private name(slot: Slot): string { return nameOf(this.session?.roster ?? [], slot); }

  private onEvent(e: SimEvent): void {
    const v = this.view;
    if (!v) return;
    const me = v.slot;
    const actor = 'p' in e ? v.players[e.p] : v.self;
    if (!actor) return;
    switch (e.k) {
      case 'spawn':
        if (e.p === me) { this.input.yaw = e.yaw; this.input.pitch = 0; }
        break;
      case 'shot': {
        const mine = e.p === me;
        const p = mine ? this.input : actor;
        this.renderer.shot(e.p, mine, e.w, e.o, e.ends, p.yaw, p.pitch);
        this.audio.play(WEAPON_SOUND[e.w]!, mine ? 0.45 : 0.9, mine ? undefined : { x: e.o[0], y: e.o[1], z: e.o[2] });
        break;
      }
      case 'hit':
        if (e.t === me) {
          const { yaw } = anglesTo(e.x - v.self.x, 0, e.z - v.self.z);
          this.hud.hurt(e.d, this.input.yaw - yaw);
          this.audio.play('hurt', 0.8);
        } else if (e.p === me) { this.hud.hit(false); this.audio.play('hit', 0.7); }
        break;
      case 'kill': {
        const own = e.p === e.t;
        if (e.t === me) this.audio.play('death', 1);
        else if (e.p === me) { this.hud.hit(true); this.audio.play('kill', 0.7); }
        const gun = `with the ${WEAPONS[e.w].name}`;
        const text = own ? (e.t === me ? 'You blew yourself up' : `${this.name(e.t)} blew themselves up`)
          : e.p === me ? `You took down ${this.name(e.t)} ${gun}` : `${this.name(e.p)} took ${e.t === me ? 'you' : this.name(e.t)} down ${gun}`;
        this.hud.feed(text);
        break;
      }
      case 'pickup': {
        const s = v.arena.pickups[e.i];
        if (!s) break;
        this.audio.play(s.kind, e.p === me ? 0.6 : 0.5, e.p === me ? undefined : { x: actor.x, y: actor.y + 1, z: actor.z });
        if (e.p === me) this.hud.feed(s.kind === 'health' ? 'Gingerbread: +40 health' : 'Ammo');
        break;
      }
      case 'boom':
        this.renderer.boom(e.at);
        this.audio.play('explosion', 1, { x: e.at[0], y: e.at[1], z: e.at[2] });
        break;
      case 'end': this.audio.play(e.winner === v.team[me] ? 'win' : 'lose', 0.9); break;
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
    v.players.forEach((p, i) => {
      const o = was.players[i];
      if (!p.alive || !o?.alive) return;
      const mine = i === v.slot;
      const at = mine ? undefined : { x: p.x, y: p.y, z: p.z };
      // Teammates are quieter, so that the steps that matter stand out.
      const loud = hostile(v, i, v.slot) ? 1 : 0.35;
      if (p.grounded) this.walked[i] = (this.walked[i] ?? 0) + Math.hypot(p.vx, p.vz) * dt;
      if ((this.walked[i] ?? 0) > 2.3) {
        this.walked[i] = 0;
        const wood = (supportBelow(v.arena, p.x, p.z, p.y + 0.01) > 0 || underRoof(v.arena, p.x, p.z));
        this.audio.play(`${wood ? 'wood' : 'step'}${Math.floor(Math.random() * 4)}` as SoundName, mine ? 0.22 : loud, at);
      }
      if (p.grounded && !o.grounded && o.vy < -4) this.audio.play('land', mine ? 0.35 : 0.8 * loud, at);
      if (p.reload > 0 && o.reload === 0) this.audio.play('reload', mine ? 0.5 : 0.6 * loud, at);
    });
    const p = v.self;
    this.dry -= dt;
    if (p.alive && p.mag[p.weapon] === 0 && p.reserve[p.weapon] === 0 && this.dry <= 0) { this.dry = 1.5; this.audio.play('empty', 0.5); }
  }
}
