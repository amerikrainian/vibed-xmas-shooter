import { AnimationClip, AnimationMixer, BoxGeometry, CapsuleGeometry, Group, LoopOnce, Mesh, MeshLambertMaterial, type AnimationAction, type Object3D } from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import type { PlayerState } from '../sim/types';
import type { Assets, ModelName } from './assets';

export const GUNS: readonly [ModelName, ModelName, ModelName] = ['blaster-d', 'blaster-n', 'blaster-q'];
const SCALE = 2.35;
const ARMS = /^(arm-left|arm-right)\./;

/** A gun mesh, or a plain box if the model is missing. Barrel along -Z. */
export function gunModel(assets: Assets, w: number): Object3D {
  const m = assets.get(GUNS[w]!);
  return m ? m.scene.clone(true) : new Mesh(new BoxGeometry(0.12, 0.2, 0.8), new MeshLambertMaterial({ color: 0x444a5a }));
}

/** The opponent: legs and body follow movement, arms keep hold of the gun. */
export class Character {
  readonly root = new Group();
  private readonly mixer: AnimationMixer | null = null;
  private readonly body = new Map<string, AnimationAction>();
  private readonly arms = new Map<string, AnimationAction>();
  private readonly guns: Object3D[] = [];
  private readonly hand = new Group();
  private current = '';
  private armTimer = 0;
  private deadFor = 0;
  /** Distance walked since the last footstep. */
  stride = 0;

  constructor(assets: Assets, name: ModelName) {
    const m = assets.get(name);
    if (m) {
      const s = clone(m.scene);
      s.scale.setScalar(SCALE);
      s.rotation.y = Math.PI;
      s.traverse((o) => { o.castShadow = true; o.frustumCulled = false; });
      this.root.add(s);
      this.mixer = new AnimationMixer(s);
      const pick = (n: string, arms: boolean): AnimationAction | null => {
        const c = m.clips.find((x) => x.name === n);
        return c ? this.mixer!.clipAction(new AnimationClip(`${n}-${arms}`, c.duration, c.tracks.filter((t) => ARMS.test(t.name) === arms))) : null;
      };
      for (const n of ['idle', 'walk', 'sprint', 'jump', 'fall', 'die']) { const a = pick(n, false); if (a) this.body.set(n, a); }
      for (const n of ['holding-both', 'holding-both-shoot', 'die']) { const a = pick(n, true); if (a) this.arms.set(n, a); }
      for (const a of [this.body.get('die'), this.arms.get('die'), this.body.get('jump')]) if (a) { a.setLoop(LoopOnce, 1); a.clampWhenFinished = true; }
      this.arms.get('holding-both')?.play();
    } else {
      const c = new Mesh(new CapsuleGeometry(0.4, 1), new MeshLambertMaterial({ color: 0xd9434a }));
      c.position.y = 0.9;
      c.castShadow = true;
      this.root.add(c);
    }
    this.hand.position.set(0.02, 0.72, -0.62);
    for (let w = 0; w < 3; w++) {
      const g = gunModel(assets, w);
      g.traverse((o) => { o.castShadow = true; });
      g.scale.setScalar(1.25);
      this.guns.push(g);
      this.hand.add(g);
    }
    this.root.add(this.hand);
  }

  shoot(): void {
    const a = this.arms.get('holding-both-shoot');
    if (a) a.reset().setEffectiveWeight(1).play();
    this.armTimer = 0.18;
    this.hand.position.z = -0.5;
  }

  private play(n: string, fade = 0.15): void {
    if (this.current === n) return;
    const next = this.body.get(n);
    if (!next) return;
    this.body.get(this.current)?.fadeOut(fade);
    next.reset().setEffectiveWeight(1).fadeIn(fade).play();
    this.current = n;
  }

  update(p: PlayerState, dt: number): void {
    this.root.position.set(p.x, p.y, p.z);
    this.root.rotation.y = p.yaw;
    const speed = Math.hypot(p.vx, p.vz);
    if (p.alive) {
      if (this.deadFor > 0) { this.arms.get('die')?.stop(); this.deadFor = 0; this.current = ''; for (const a of this.body.values()) a.stop(); }
      this.play(!p.grounded ? (p.vy > 0 ? 'jump' : 'fall') : speed > 4.5 ? 'sprint' : speed > 0.6 ? 'walk' : 'idle');
      const run = this.body.get(this.current);
      if (run && (this.current === 'sprint' || this.current === 'walk')) run.timeScale = Math.max(0.6, speed / (this.current === 'sprint' ? 6 : 3));
      if (this.armTimer > 0 && (this.armTimer -= dt) <= 0) this.arms.get('holding-both-shoot')?.stop();
    } else {
      if (this.deadFor === 0) { this.play('die', 0.05); this.arms.get('die')?.reset().play(); }
      this.deadFor += dt;
    }
    this.hand.visible = p.alive;
    this.hand.rotation.x = p.pitch * 0.8;
    this.hand.position.z += (-0.62 - this.hand.position.z) * Math.min(1, dt * 12);
    this.guns.forEach((g, i) => { g.visible = i === p.weapon; });
    this.root.visible = p.alive || this.deadFor < 1.8;
    // Newly spawned players blink until they can be hurt.
    if (p.alive && p.protect > 0) this.root.visible = Math.floor(p.protect / 5) % 2 === 0;
    this.mixer?.update(dt);
  }
}
