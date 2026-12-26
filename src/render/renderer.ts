import {
  Color, DirectionalLight, Fog, Frustum, Group, HemisphereLight, Matrix4, Mesh, MeshBasicMaterial, PCFShadowMap, PerspectiveCamera, RingGeometry, Scene, Sphere, SphereGeometry, Vector3, WebGLRenderer, type BufferGeometry, type Object3D,
} from 'three';
import { ARENA, type Arena } from '../sim/arena';
import { EYE_HEIGHT, LAUNCHER } from '../sim/constants';
import type { PlayerState, Slot, Vec3 } from '../sim/types';
import { nameOf, type Seat, type View } from '../net/session';
import type { Quality } from '../settings';
import { buildArena } from './arenaView';
import type { Assets } from './assets';
import { Character, LOOKS, gunModel } from './characters';
import { Effects } from './effects';
import { PRESETS } from './quality';

const SKY = 0xbcd6ee;
const GUN_REST = new Vector3(0.2, -0.17, -0.5);

export class Renderer {
  readonly effects = new Effects();
  readonly gl: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(80, 1, 0.05, 160);
  private readonly gunScene = new Scene();
  private readonly gunCamera = new PerspectiveCamera(55, 1, 0.01, 10);
  private readonly gunRoot = new Group();
  private readonly guns: Object3D[] = [];
  private readonly flash: Mesh;
  private readonly sun = new DirectionalLight(0xfff1dc, 2.4);
  /** By slot, made when the slot is first occupied. */
  private readonly bodies: (Character | undefined)[] = [];
  private readonly frustum = new Frustum();
  private readonly matrix = new Matrix4();
  private readonly bounds = new Sphere(new Vector3(), 2.5);
  private pickups: { root: Group; item: Object3D; ring: Mesh }[] = [];
  private arena: Arena | null = null;
  private level: Group | null = null;
  private readonly rockets: Object3D[] = [];
  private kick = 0;
  private flashFor = 0;
  private bob = 0;
  private eyeY = 0;
  private lower = 0;
  private lastWeapon = -1;
  private time = 0;
  private shake = 0;
  quality: Quality = 'medium';

  constructor(canvas: HTMLCanvasElement, private readonly assets: Assets) {
    this.gl = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    // Checking waits for the driver to finish each shader, which shows as a stutter when a match starts.
    this.gl.debug.checkShaderErrors = import.meta.env.DEV;
    this.gl.autoClear = false;
    this.gl.info.autoReset = false; // two passes make one frame
    this.gl.shadowMap.type = PCFShadowMap;
    this.scene.background = new Color(SKY);
    this.scene.fog = new Fog(SKY, 32, 90);
    this.scene.add(new HemisphereLight(0xe6f1ff, 0x9aa5bb, 1.7), this.sun, this.sun.target, this.effects.root);
    this.sun.position.set(14, 26, 10);
    this.sun.shadow.bias = -0.0008;
    this.sun.shadow.normalBias = 0.03;

    for (let i = 0; i < 24; i++) {
      const m = assets.get('grenade-a');
      const r: Object3D = m ? m.scene.clone(true) : new Mesh(new SphereGeometry(0.15), new MeshBasicMaterial({ color: 0xff8a30 }));
      if (m) r.scale.setScalar(1.6);
      r.visible = false;
      this.rockets.push(r);
      this.scene.add(r);
    }

    this.gunScene.add(new HemisphereLight(0xffffff, 0x9aa5bb, 2.2));
    const key = new DirectionalLight(0xfff1dc, 1.8);
    key.position.set(1, 2, 1);
    this.gunScene.add(key, this.gunRoot);
    for (let w = 0; w < 3; w++) { const g = gunModel(assets, w); this.guns.push(g); this.gunRoot.add(g); }
    this.flash = new Mesh(new SphereGeometry(0.07, 8, 6), new MeshBasicMaterial({ color: 0xffd27a }));
    this.flash.position.set(0, 0.03, -0.5);
    this.flash.visible = false;
    this.gunRoot.add(this.flash);
    this.gunRoot.scale.setScalar(0.46);
    this.setArena(ARENA);
    this.resize();
  }

  /** Puts up a level and takes the previous one down. */
  setArena(arena: Arena): void {
    if (arena === this.arena) return;
    this.arena = this.effects.arena = arena;
    if (this.level) {
      this.scene.remove(this.level);
      // Only what buildArena and the rings made themselves; models from the asset store are shared.
      this.level.traverse((o) => { if (o instanceof Mesh && o.userData['own'] === true) (o.geometry as BufferGeometry).dispose(); });
    }
    const level = this.level = buildArena(this.assets, arena);
    this.pickups = [];
    for (const p of arena.pickups) {
      const health = p.kind === 'health';
      const root = new Group();
      root.position.set(p.x, p.y, p.z);
      const ring = new Mesh(new RingGeometry(0.55, 0.72, 28).rotateX(-Math.PI / 2), new MeshBasicMaterial({ color: health ? 0xe23b48 : 0x2b6cff, transparent: true, opacity: 0.85 }));
      ring.position.y = 0.06;
      ring.userData['own'] = true;
      const model = this.assets.get(health ? 'gingerbread-man' : 'crate-small');
      const item: Object3D = model ? model.scene.clone(true) : new Mesh(new SphereGeometry(0.25), new MeshBasicMaterial({ color: health ? 0xe23b48 : 0x2b6cff }));
      if (model) item.scale.setScalar(health ? 2 : 0.9);
      item.traverse((o) => { o.castShadow = true; });
      root.add(ring, item);
      level.add(root);
      this.pickups.push({ root, item, ring });
    }
    this.scene.add(level);
    // The sun looks down at an angle: leave room around the level for that.
    Object.assign(this.sun.shadow.camera, { left: -arena.hx - 5, right: arena.hx + 5, top: arena.hz + 7, bottom: -arena.hz - 7, near: 1, far: 80 });
    this.sun.shadow.camera.updateProjectionMatrix();
    this.sun.position.set(14, 26, 10).multiplyScalar(arena.hx > 24 ? 1.3 : 1);
  }

  setQuality(q: Quality): void {
    this.quality = q;
    const p = PRESETS[q];
    this.effects.density = p.particles;
    this.gl.shadowMap.enabled = p.shadows > 0;
    this.sun.castShadow = p.shadows > 0;
    if (p.shadows > 0 && this.sun.shadow.mapSize.x !== p.shadows) {
      this.sun.shadow.mapSize.set(p.shadows, p.shadows);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    this.resize();
  }

  resize(): void {
    const el = this.gl.domElement;
    const w = Math.max(1, el.clientWidth);
    const h = Math.max(1, el.clientHeight);
    this.gl.setPixelRatio(Math.min(devicePixelRatio, PRESETS[this.quality].pixelRatio));
    this.gl.setSize(w, h, false);
    for (const c of [this.camera, this.gunCamera]) { c.aspect = w / h; c.updateProjectionMatrix(); }
  }

  /** `fov` is horizontal-ish for 16:9 screens; three.js wants vertical. */
  setFov(fov: number): void {
    this.camera.fov = (2 * Math.atan(Math.tan((fov * Math.PI) / 360) * (9 / 16)) * 180) / Math.PI;
    this.camera.updateProjectionMatrix();
  }

  shot(slot: Slot, self: boolean, w: number, from: Vec3, ends: Vec3[], yaw: number, pitch: number): void {
    const muzzle = new Vector3(...from);
    const side = self ? 0.2 : 0.05;
    muzzle.x += Math.cos(yaw) * side - Math.sin(yaw) * 0.7;
    muzzle.z += -Math.sin(yaw) * side - Math.cos(yaw) * 0.7;
    muzzle.y += (self ? -0.14 : -0.75) + Math.sin(pitch) * 0.6;
    for (const e of ends) { this.effects.tracer(muzzle, e); this.effects.impact(e); }
    if (self) { this.kick = w === 0 ? 0.5 : 1; this.flashFor = 0.05; if (w === LAUNCHER) this.shake = Math.max(this.shake, 0.15); }
    else { this.bodies[slot]?.shoot(); this.effects.burst([muzzle.x, muzzle.y, muzzle.z], 4, 0xffd27a, 2, 0.12); }
  }

  boom(at: Vec3): void {
    this.effects.blast(at);
    const d = this.camera.position.distanceTo(new Vector3(...at));
    this.shake = Math.max(this.shake, Math.max(0, 1 - d / 12) * 0.5);
  }

  /** Moves everything to match the view and draws one frame. */
  draw(v: View | null, look: { yaw: number; pitch: number }, dt: number, roster: readonly Seat[] = []): void {
    this.time += dt;
    this.setArena(v ? v.arena : ARENA);
    this.effects.update(dt, this.camera.position);
    if (v) this.place(v, look, dt, roster);
    else {
      const a = this.time * 0.06;
      this.camera.position.set(Math.cos(a) * 17, 8.5, Math.sin(a) * 12);
      this.camera.lookAt(0, 1.5, 0);
      for (const b of this.bodies) if (b) b.root.visible = false;
      for (const r of this.rockets) r.visible = false;
      this.pickups.forEach((p) => { p.item.visible = true; this.float(p.item); });
    }
    this.gl.info.reset();
    this.gl.clear();
    this.gl.render(this.scene, this.camera);
    if (v?.self.alive) { this.gl.clearDepth(); this.gl.render(this.gunScene, this.gunCamera); }
  }

  private float(item: Object3D): void {
    item.position.y = 0.45 + Math.sin(this.time * 2.4) * 0.1;
    item.rotation.y = this.time * 1.5;
  }

  private body(slot: Slot): Character {
    let b = this.bodies[slot];
    if (!b) {
      b = this.bodies[slot] = new Character(this.assets, LOOKS[slot % LOOKS.length]!);
      this.scene.add(b.root);
    }
    return b;
  }

  private place(v: View, look: { yaw: number; pitch: number }, dt: number, roster: readonly Seat[]): void {
    const s = v.self;
    // Steps and respawns move the feet at once; the eye follows a little later, except when it is far off.
    const eye = s.y + EYE_HEIGHT;
    this.eyeY = Math.abs(eye - this.eyeY) > 1.2 || !s.grounded ? eye : this.eyeY + (eye - this.eyeY) * Math.min(1, dt * 18);
    this.shake = Math.max(0, this.shake - dt * 1.4);
    const j = (): number => (Math.random() - 0.5) * this.shake * 0.12;
    if (s.alive) {
      this.camera.position.set(s.x, this.eyeY, s.z);
      this.camera.rotation.set(look.pitch + j(), look.yaw + j(), 0, 'YXZ');
    } else {
      // Look down on where we fell.
      this.camera.position.set(s.x, s.y + 2.6, s.z);
      this.camera.rotation.set(-0.55, look.yaw, 0, 'YXZ');
    }
    this.camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse));
    for (let i = 0; i < Math.max(v.players.length, this.bodies.length); i++) {
      const p = v.players[i];
      if (!p?.present || (i === v.slot && (s.alive || s.deaths === 0))) { const b = this.bodies[i]; if (b) b.root.visible = false; continue; }
      const b = this.body(i);
      this.bounds.center.set(p.x, p.y + 1, p.z);
      b.mark(!v.rules.teams || i === v.slot ? null : v.team[i] === v.team[v.slot] ? 'ally' : 'enemy', nameOf(roster, i));
      b.update(p, dt, this.frustum.intersectsSphere(this.bounds));
    }

    this.pickups.forEach((p, i) => {
      const ready = v.pickups[i] === 0;
      p.item.visible = ready;
      (p.ring.material as MeshBasicMaterial).opacity = ready ? 0.85 : 0.2;
      if (ready) this.float(p.item);
    });
    this.rockets.forEach((r, i) => {
      const q = v.projectiles[i];
      r.visible = q !== undefined;
      if (!q) return;
      r.position.set(q.x, q.y - 0.15, q.z);
      r.rotation.set(this.time * 9, 0, this.time * 7);
      if (Math.random() < 0.5) this.effects.burst([q.x, q.y, q.z], 1, 0x8a8f9a, 0.4, 0.6);
    });
    this.placeGun(s, dt);
  }

  private placeGun(s: PlayerState, dt: number): void {
    if (s.weapon !== this.lastWeapon) { this.lastWeapon = s.weapon; this.lower = 1; }
    this.guns.forEach((g, i) => { g.visible = i === s.weapon; });
    const speed = s.grounded ? Math.hypot(s.vx, s.vz) : 0;
    this.bob += speed * dt * 1.5;
    this.kick = Math.max(0, this.kick - dt * 7);
    this.lower += ((s.reload > 0 ? 0.85 : 0) - this.lower) * Math.min(1, dt * 9);
    this.flashFor -= dt;
    this.flash.visible = this.flashFor > 0;
    const sway = Math.min(1, speed / 7) * 0.012;
    this.gunRoot.position.set(GUN_REST.x + Math.sin(this.bob) * sway, GUN_REST.y + Math.abs(Math.cos(this.bob)) * sway - this.lower * 0.3, GUN_REST.z + this.kick * 0.09);
    this.gunRoot.rotation.set(this.kick * 0.12 - this.lower * 0.7, 0.05, 0);
  }

}
