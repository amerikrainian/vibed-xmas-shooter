import {
  AnimationClip, AnimationMixer, BoxGeometry, CanvasTexture, CapsuleGeometry, Group, LoopOnce, Mesh, MeshBasicMaterial, MeshLambertMaterial, RingGeometry, Sprite, SpriteMaterial, type AnimationAction, type Object3D,
} from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import type { PlayerState } from '../sim/types';
import { PACKS, type Assets, type ModelName } from './assets';

export const GUNS: readonly [ModelName, ModelName, ModelName] = ['blaster-d', 'blaster-n', 'blaster-q'];
/** The character for each slot. `LOOK_NAMES` in session.ts names them. */
export const LOOKS = PACKS['mini-characters'];
const SCALE = 2.35;
const ARMS = /^(arm-left|arm-right)\./;

/** A gun mesh, or a plain box if the model is missing. Barrel along -Z. */
export function gunModel(assets: Assets, w: number): Object3D {
  const m = assets.get(GUNS[w]!);
  return m ? m.scene.clone(true) : new Mesh(new BoxGeometry(0.12, 0.2, 0.8), new MeshLambertMaterial({ color: 0x444a5a }));
}

/** A name with an arrow under it, drawn once into a texture. */
function nameTag(text: string): Sprite {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.font = '600 30px system-ui, sans-serif';
  g.textAlign = 'center';
  g.lineWidth = 6;
  g.strokeStyle = '#10203a';
  g.fillStyle = '#8fd0ff';
  g.strokeText(text, 128, 32, 246);
  g.fillText(text, 128, 32, 246);
  g.beginPath();
  g.moveTo(116, 44);
  g.lineTo(140, 44);
  g.lineTo(128, 60);
  g.closePath();
  g.stroke();
  g.fill();
  const s = new Sprite(new SpriteMaterial({ map: new CanvasTexture(c), depthTest: false, transparent: true, fog: false }));
  s.scale.set(2, 0.5, 1);
  s.position.y = 2.55;
  return s;
}
const RING = new RingGeometry(0.5, 0.62, 24).rotateX(-Math.PI / 2);

/** Another player: legs and body follow movement, arms keep hold of the gun. */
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
  private tag: Sprite | null = null;
  private tagText = '';
  private readonly ring = new Mesh(RING, new MeshBasicMaterial({ transparent: true, opacity: 0.8, depthWrite: false }));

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
    this.ring.position.y = 0.04;
    this.ring.visible = false;
    this.root.add(this.hand, this.ring);
  }

  /** In team matches, teammates carry their name and a blue ring, and enemies a red ring. */
  mark(side: 'ally' | 'enemy' | null, name: string): void {
    this.ring.visible = side !== null;
    this.ring.material.color.set(side === 'ally' ? 0x3f9dff : 0xff3b3b);
    const text = side === 'ally' ? name : '';
    if (text === this.tagText) return;
    this.tagText = text;
    if (this.tag) { this.root.remove(this.tag); this.tag.material.map?.dispose(); this.tag.material.dispose(); }
    this.tag = text ? nameTag(text) : null;
    if (this.tag) this.root.add(this.tag);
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

  /** `seen` is whether any of it could be on screen. Out of sight, the skeleton is not worth moving. */
  update(p: PlayerState, dt: number, seen = true): void {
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
    if (this.tag) this.tag.visible = p.alive;
    if (!seen) this.root.visible = false;
    if (this.root.visible) this.mixer?.update(dt);
  }
}
