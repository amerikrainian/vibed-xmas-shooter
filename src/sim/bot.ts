import { LAUNCHER, MAX_HP, PROJECTILE_SPEED, WEAPONS, secs, type WeaponId } from './constants';
import { canSee, type Arena } from './arena';
import { anglesTo, clamp, rand, wrapAngle } from './math';
import { navFor, walk, type Nav } from './nav';
import { neutralInput, newPlayer } from './player';
import type { PlayerInput, PlayerState, Slot, Vec3, World } from './types';
import { eyeOf, hostile } from './world';

export type Difficulty = 'easy' | 'medium' | 'hard';
interface Skill { react: number; error: number; turn: number; trigger: number; burst: number; rest: number; strafe: number; launcher: boolean }
const SKILL: Record<Difficulty, Skill> = {
  easy: { react: secs(0.75), error: 0.085, turn: 0.05, trigger: 0.1, burst: 18, rest: 45, strafe: 0.45, launcher: false },
  medium: { react: secs(0.4), error: 0.045, turn: 0.09, trigger: 0.07, burst: 40, rest: 24, strafe: 0.8, launcher: true },
  hard: { react: secs(0.18), error: 0.02, turn: 0.17, trigger: 0.05, burst: 90, rest: 8, strafe: 1, launcher: true },
};

/** How often a bot goes after a person rather than another bot, when it has the choice. */
export const HUMAN_BIAS = 0.7;
const QUARRY_TICKS = secs(12);
/** A bot learns this often roughly where its quarry is. In between it may arrive to find them gone. */
const TRACK_TICKS = secs(4);

const NOBODY: Readonly<PlayerState> = { ...newPlayer(), present: false, x: 1000 };

/** Reads the world like a player would, hunts one enemy at a time, and answers with a PlayerInput. Never writes to the world. */
export class Bot {
  private readonly rnd: { rng: number };
  private arena!: Arena;
  private nav!: Nav;
  private path: number[] = [];
  private pathAge = 0;
  private goal = -1;
  private seen = 0;
  private lastSeen: Vec3 | null = null;
  private err = { yaw: 0, pitch: 0, ticks: 0 };
  private strafe = { dir: 1, ticks: 0 };
  private burst = 0;
  private weapon: WeaponId = 0;
  private weaponTicks = 0;
  private anchor = { x: 0, z: 0, ticks: 0 };
  private unstick = 0;
  private roam = -1;
  /** The enemy being hunted, or -1. */
  private target: Slot = -1;
  private rescan = 0;
  /** The enemy to go looking for while none is in sight, and how long to keep at it. */
  private quarry: Slot = -1;
  private quarryTicks = 0;
  private afterPeople = false;
  private roamTicks = 0;

  constructor(readonly slot: Slot, readonly difficulty: Difficulty, seed: number) { this.rnd = { rng: seed | 0 }; }

  think(w: World): PlayerInput {
    if (w.arena !== this.arena) {
      this.arena = w.arena;
      this.nav = navFor(w.arena);
      this.path = [];
      this.roam = this.quarry = -1;
      this.lastSeen = null;
    }
    const me = w.players[this.slot]!;
    const skill = SKILL[this.difficulty];
    const input = neutralInput(me.yaw, me.pitch, this.weapon);
    if (!me.alive || w.phase !== 'playing') {
      this.path = [];
      this.seen = 0;
      this.lastSeen = null;
      this.weapon = 0;
      this.anchor.ticks = 0;
      return { ...input, weapon: 0 };
    }

    const visible = this.chooseTarget(w, me);
    // With nobody to fight, a dead stand-in keeps the rest simple: it is never visible.
    const foe = w.players[this.target] ?? NOBODY;
    this.seen = visible ? this.seen + 1 : Math.max(0, this.seen - 3);
    if (visible) this.lastSeen = [foe.x, foe.y, foe.z];
    if (!foe.alive) this.lastSeen = null;
    const dist = Math.hypot(foe.x - me.x, foe.y - me.y, foe.z - me.z);
    const engaged = visible && this.seen > skill.react;

    this.chooseWeapon(w, dist, engaged, skill);
    input.weapon = this.weapon;
    const def = WEAPONS[me.weapon];
    if (!visible && me.mag[me.weapon] < def.mag * 0.5) input.reload = true;

    // Travel
    const goal = this.chooseGoal(w, visible);
    let dir = this.follow(me, goal);
    const wantsPickup = goal.pickup;
    if (visible && !wantsPickup && dist < (me.weapon === 1 ? 5 : 13)) dir = this.sidestep(me, foe, dist, skill);
    else if (visible && !wantsPickup) dir = this.blend(dir, this.sidestep(me, foe, dist, skill), 0.45 * skill.strafe);

    // Look
    let look: { yaw: number; pitch: number };
    if (engaged || (visible && this.seen > skill.react / 2)) {
      const t = me.weapon === LAUNCHER ? dist / PROJECTILE_SPEED : 0;
      const aimY = me.weapon === LAUNCHER && foe.grounded ? 0.25 : 1.1;
      look = anglesTo(foe.x + foe.vx * t - me.x, foe.y + aimY - (me.y + 1.6), foe.z + foe.vz * t - me.z);
      if (--this.err.ticks <= 0) {
        const moving = 0.6 + 0.6 * Math.min(1, Math.hypot(foe.vx, foe.vz) / 7);
        const scale = skill.error * moving;
        this.err = { yaw: (rand(this.rnd) * 2 - 1) * scale * 1.6, pitch: (rand(this.rnd) * 2 - 1) * scale, ticks: 12 + Math.floor(rand(this.rnd) * 18) };
      }
      look.yaw += this.err.yaw;
      look.pitch += this.err.pitch;
    } else if (this.lastSeen && Math.hypot(this.lastSeen[0] - me.x, this.lastSeen[2] - me.z) > 1.5) {
      look = anglesTo(this.lastSeen[0] - me.x, this.lastSeen[1] - me.y, this.lastSeen[2] - me.z);
    } else look = dir ? { yaw: Math.atan2(-dir[0], -dir[1]), pitch: 0 } : { yaw: me.yaw + 0.03, pitch: 0 };
    const dy = wrapAngle(look.yaw - me.yaw);
    const dp = look.pitch - me.pitch;
    input.yaw = wrapAngle(me.yaw + clamp(dy * 0.35, -skill.turn, skill.turn));
    input.pitch = me.pitch + clamp(dp * 0.35, -skill.turn, skill.turn);

    if (engaged && Math.abs(dy) < skill.trigger && Math.abs(dp) < skill.trigger && dist < (me.weapon === 1 ? 14 : 60)) {
      if (this.burst > 0 && !(me.weapon === LAUNCHER && dist < 4)) input.fire = true;
      if (--this.burst < -skill.rest) this.burst = Math.ceil(skill.burst * (0.6 + rand(this.rnd) * 0.8));
    } else if (this.burst <= 0) this.burst++;

    // Unstick
    if (Math.hypot(me.x - this.anchor.x, me.z - this.anchor.z) > 0.8) this.anchor = { x: me.x, z: me.z, ticks: 0 };
    else if (++this.anchor.ticks > 75) {
      this.anchor.ticks = 0;
      this.unstick = 25;
      this.path = [];
      this.roam = -1;
      this.strafe = { dir: -this.strafe.dir, ticks: 40 };
    }
    if (this.unstick > 0) {
      this.unstick--;
      const a = rand(this.rnd) * 0.6 + this.anchor.x * 7;
      dir = [Math.cos(a), Math.sin(a)];
      input.jump = this.unstick === 20;
    } else if (visible && this.difficulty !== 'easy' && rand(this.rnd) < 0.006) input.jump = true;

    dir = this.spread(w, me, dir);
    if (dir) {
      const s = Math.sin(input.yaw);
      const c = Math.cos(input.yaw);
      input.fwd = clamp(-s * dir[0] - c * dir[1], -1, 1);
      input.right = clamp(c * dir[0] - s * dir[1], -1, 1);
    }
    return input;
  }

  /**
   * Picks the nearest enemy in sight, or failing that keeps after the last one. Returns whether the target can be seen.
   * Only the target is looked at every tick; everyone else six times a second, so eight bots cost little more than eight times one.
   */
  private chooseTarget(w: World, me: PlayerState): boolean {
    const eye = eyeOf(me);
    const sees = (p: PlayerState): boolean => p.alive && canSee(this.arena, eye, [p.x, p.y + 1.1, p.z]);
    const now = w.players[this.target];
    const valid = now?.alive === true && hostile(w, this.target, this.slot);
    let visible = valid && sees(now);
    if (--this.rescan > 0) return visible;
    this.rescan = 10;
    this.chooseQuarry(w);
    let best = this.target;
    // Someone else has to be clearly closer to be worth turning for.
    let bd = visible ? Math.hypot(now!.x - me.x, now!.y - me.y, now!.z - me.z) - 4 : Infinity;
    w.players.forEach((p, i) => {
      if (i === this.target || !p.alive || !hostile(w, i, this.slot)) return;
      const d = Math.hypot(p.x - me.x, p.y - me.y, p.z - me.z);
      if (d * (i === this.quarry ? 0.5 : 1) < bd && sees(p)) { bd = d * (i === this.quarry ? 0.5 : 1); best = i; visible = true; }
    });
    if (best !== this.target) { this.target = best; this.seen = 0; } else if (!valid) this.target = -1;
    return visible;
  }

  /** The choice between people and bots holds for a while, so that a death does not send every hunter elsewhere. */
  private chooseQuarry(w: World): void {
    this.quarryTicks -= 10;
    const over = this.quarryTicks <= 0;
    if (over) { this.quarryTicks = QUARRY_TICKS; this.afterPeople = rand(this.rnd) < HUMAN_BIAS; }
    const people: Slot[] = [];
    const bots: Slot[] = [];
    w.players.forEach((p, i) => { if (p.alive && hostile(w, i, this.slot)) (w.human[i] ? people : bots).push(i); });
    const [first, second] = this.afterPeople ? [people, bots] : [bots, people];
    const from = first.length > 0 ? first : second;
    if (!over && from.includes(this.quarry)) return;
    this.quarry = from[Math.floor(rand(this.rnd) * from.length)] ?? -1;
    this.roamTicks = 0;
  }
  /** Who this bot is after, for tests. */
  get hunting(): Slot { return this.quarry; }

  /** Steers away from anyone standing in the same spot, so that groups do not walk inside each other. */
  private spread(w: World, me: PlayerState, dir: [number, number] | null): [number, number] | null {
    if (w.players.length < 3 || this.unstick > 0) return dir;
    for (let i = 0; i < w.players.length; i++) {
      const p = w.players[i]!;
      if (i === this.slot || !p.alive || Math.abs(p.y - me.y) > 1) continue;
      const dx = me.x - p.x;
      const dz = me.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > 1.1) continue;
      // Exactly on top of each other there is no direction, so each slot has its own.
      const away: [number, number] = d > 0.05 ? [dx / d, dz / d] : [Math.cos(this.slot * 0.8), Math.sin(this.slot * 0.8)];
      if (walk(this.arena, me.x, me.y, me.z, me.x + away[0] * 0.8, me.z + away[1] * 0.8, 0.5) !== null) return this.blend(dir, away, 0.45);
    }
    return dir;
  }

  private chooseWeapon(w: World, dist: number, engaged: boolean, skill: Skill): void {
    const me = w.players[this.slot]!;
    if (this.weaponTicks > 0) this.weaponTicks--;
    const has = (i: WeaponId): boolean => me.mag[i] + me.reserve[i] > 0;
    if (this.weaponTicks > 0 && has(this.weapon)) return;
    let want: WeaponId = 0;
    if (dist < 7 && has(1)) want = 1;
    else if (engaged && skill.launcher && dist > 6 && dist < 16 && has(LAUNCHER) && rand(this.rnd) < 0.35) want = LAUNCHER;
    if (!has(want)) want = has(0) ? 0 : has(1) ? 1 : LAUNCHER;
    if (want !== this.weapon) this.weapon = want;
    this.weaponTicks = 90;
  }

  private chooseGoal(w: World, visible: boolean): { node: number; pickup: boolean } {
    const me = w.players[this.slot]!;
    const lowAmmo = me.mag[0] + me.reserve[0] < 24;
    const nearest = (kind: 'health' | 'ammo'): number => {
      let best = -1;
      let bd = Infinity;
      this.arena.pickups.forEach((p, i) => {
        if (p.kind !== kind || w.pickups[i]! > 60) return;
        const d = Math.hypot(p.x - me.x, p.z - me.z) + Math.abs(p.y - me.y) * 2;
        if (d < bd) { bd = d; best = i; }
      });
      return best;
    };
    let pick = -1;
    if (me.hp < (visible ? 35 : 70)) pick = nearest('health');
    if (pick < 0 && lowAmmo) pick = nearest('ammo');
    if (pick >= 0) {
      const p = this.arena.pickups[pick]!;
      return { node: this.nav.nearest(p.x, p.y, p.z), pickup: true };
    }
    if (this.lastSeen) {
      const n = this.nav.nearest(...this.lastSeen);
      if (visible || Math.hypot(this.lastSeen[0] - me.x, this.lastSeen[2] - me.z) > 1.5) return { node: n, pickup: false };
      this.lastSeen = null;
    }
    // Nobody in sight: head for where the quarry was when last heard of, or patrol if there is none.
    const here = this.roam >= 0 ? this.nav.nodes[this.roam]! : null;
    const arrived = !here || Math.hypot(here.x - me.x, here.z - me.z) < 1.2;
    const prey = w.players[this.quarry];
    if (prey?.alive) {
      if (--this.roamTicks <= 0 || this.roam < 0 || (arrived && this.roamTicks < TRACK_TICKS - 30)) { this.roam = this.nav.nearest(prey.x, prey.y, prey.z); this.roamTicks = TRACK_TICKS; }
    } else if (arrived) {
      const spots = me.hp < MAX_HP ? this.arena.pickups : [...this.arena.pickups, ...this.arena.spawns];
      const s = spots[Math.floor(rand(this.rnd) * spots.length)]!;
      this.roam = this.nav.nearest(s.x, s.y, s.z);
    }
    return { node: this.roam, pickup: false };
  }

  private follow(me: { x: number; y: number; z: number; grounded: boolean }, goal: { node: number; pickup: boolean }): [number, number] | null {
    if (--this.pathAge <= 0 || this.path.length === 0 || goal.node !== this.goal) {
      if (me.grounded && (this.pathAge <= 0 || this.path.length === 0)) {
        this.goal = goal.node;
        this.path = this.nav.path(this.nav.nearest(me.x, me.y, me.z), goal.node);
        this.pathAge = 30;
      }
    }
    // Skip ahead to the furthest of the next few nodes that can be reached in a straight line.
    if (me.grounded)
      for (let i = Math.min(4, this.path.length - 1); i > 0; i--) {
        const n = this.nav.nodes[this.path[i]!]!;
        const y = walk(this.arena, me.x, me.y, me.z, n.x, n.z, 0.5);
        if (y !== null && Math.abs(y - n.y) < 0.5) { this.path.splice(0, i); break; }
      }
    const next = this.path[0] === undefined ? null : this.nav.nodes[this.path[0]]!;
    if (!next) return null;
    const dx = next.x - me.x;
    const dz = next.z - me.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.35) {
      this.path.shift();
      if (this.path.length > 0) return this.follow(me, goal);
      return null;
    }
    return [dx / d, dz / d];
  }

  private sidestep(me: { x: number; y: number; z: number }, foe: { x: number; z: number }, dist: number, skill: Skill): [number, number] {
    if (--this.strafe.ticks <= 0) this.strafe = { dir: rand(this.rnd) < 0.5 ? 1 : -1, ticks: 25 + Math.floor(rand(this.rnd) * 50) };
    const fx = (foe.x - me.x) / Math.max(0.01, dist);
    const fz = (foe.z - me.z) / Math.max(0.01, dist);
    const push = dist < 3 ? -0.5 : dist > 8 ? 0.4 : 0;
    let x = -fz * this.strafe.dir * skill.strafe + fx * push;
    let z = fx * this.strafe.dir * skill.strafe + fz * push;
    if (walk(this.arena, me.x, me.y, me.z, me.x + x * 0.8, me.z + z * 0.8, 4) === null) {
      this.strafe.dir = -this.strafe.dir;
      x = -x;
      z = -z;
    }
    return [x, z];
  }

  private blend(a: [number, number] | null, b: [number, number], k: number): [number, number] {
    if (!a) return b;
    const x = a[0] * (1 - k) + b[0] * k;
    const z = a[1] * (1 - k) + b[1] * k;
    const l = Math.max(1, Math.hypot(x, z));
    return [x / l, z / l];
  }
}
