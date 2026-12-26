import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, Group, Mesh, MeshBasicMaterial, NormalBlending, Points, PointsMaterial, SphereGeometry, Vector3,
} from 'three';
import { underRoof, type Arena } from '../sim/arena';
import type { Vec3 } from '../sim/types';

const MAX = 700;
const FLAKES = 900;

/** Pooled particles, tracers, blasts and falling snow. Allocates nothing while playing. */
export class Effects {
  readonly root = new Group();
  /** 0..1, scales how many particles each effect spawns. */
  density = 1;
  private readonly pos = new Float32Array(MAX * 3);
  private readonly vel = new Float32Array(MAX * 3);
  private readonly col = new Float32Array(MAX * 3);
  private readonly life = new Float32Array(MAX);
  private readonly points: Points;
  private next = 0;
  private readonly tracers: { mesh: Mesh; life: number }[] = [];
  private readonly blasts: { mesh: Mesh<SphereGeometry, MeshBasicMaterial>; life: number }[] = [];
  private readonly snow: Points;
  private readonly flake = new Float32Array(FLAKES * 3);
  private readonly tmp = new Color();
  /** The level, for keeping snow outdoors. */
  arena: Arena | null = null;

  constructor() {
    this.pos.fill(-1000);
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.pos, 3).setUsage(DynamicDrawUsage));
    g.setAttribute('color', new BufferAttribute(this.col, 3).setUsage(DynamicDrawUsage));
    this.points = new Points(g, new PointsMaterial({ size: 0.14, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false }));
    this.points.frustumCulled = false;
    this.root.add(this.points);
    for (let i = 0; i < 48; i++) {
      const mesh = new Mesh(new BoxGeometry(0.03, 0.03, 1), new MeshBasicMaterial({ color: 0xffb040, transparent: true, blending: NormalBlending, depthWrite: false }));
      mesh.visible = false;
      this.tracers.push({ mesh, life: 0 });
      this.root.add(mesh);
    }
    for (let i = 0; i < 8; i++) {
      const mesh = new Mesh(new SphereGeometry(1, 16, 10), new MeshBasicMaterial({ color: 0xffa050, transparent: true, blending: AdditiveBlending, depthWrite: false }));
      mesh.visible = false;
      this.blasts.push({ mesh, life: 0 });
      this.root.add(mesh);
    }
    for (let i = 0; i < FLAKES; i++) this.flake.set([(Math.random() - 0.5) * 56, Math.random() * 14, (Math.random() - 0.5) * 44], i * 3);
    const s = new BufferGeometry();
    s.setAttribute('position', new BufferAttribute(this.flake, 3).setUsage(DynamicDrawUsage));
    this.snow = new Points(s, new PointsMaterial({ size: 0.07, color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false }));
    this.snow.frustumCulled = false;
    this.root.add(this.snow);
  }

  burst(at: Vec3, n: number, color: number, speed: number, life: number): void {
    this.tmp.set(color);
    for (let i = 0; i < Math.ceil(n * this.density); i++) {
      const k = this.next;
      this.next = (k + 1) % MAX;
      const a = Math.random() * Math.PI * 2;
      const u = Math.random() * 1.6 - 0.6;
      const v = speed * (0.4 + Math.random() * 0.6);
      this.pos.set(at, k * 3);
      this.vel.set([Math.cos(a) * v, u * v, Math.sin(a) * v], k * 3);
      this.col.set([this.tmp.r, this.tmp.g, this.tmp.b], k * 3);
      this.life[k] = life * (0.6 + Math.random() * 0.4);
    }
  }

  tracer(from: Vector3, to: Vec3): void {
    const t = this.tracers.reduce((a, b) => (b.life < a.life ? b : a));
    const end = new Vector3(...to);
    t.mesh.position.copy(from).lerp(end, 0.5);
    t.mesh.scale.z = Math.max(0.01, from.distanceTo(end));
    t.mesh.lookAt(end);
    t.mesh.visible = true;
    t.life = 0.09;
  }

  impact(at: Vec3): void { this.burst(at, 5, 0xffffff, 2.2, 0.4); }

  blast(at: Vec3): void {
    const b = this.blasts.reduce((x, y) => (y.life < x.life ? y : x));
    b.mesh.position.set(...at);
    b.life = 0.35;
    b.mesh.visible = true;
    this.burst(at, 40, 0xff8a30, 9, 0.7);
    this.burst(at, 24, 0x555a66, 5, 1.1);
  }

  update(dt: number, eye: Vector3): void {
    for (let i = 0; i < MAX; i++) {
      if (this.life[i]! <= 0) continue;
      this.life[i]! -= dt;
      const k = i * 3;
      if (this.life[i]! <= 0) { this.pos[k + 1] = -1000; continue; }
      this.vel[k + 1]! -= 9 * dt;
      for (let j = 0; j < 3; j++) this.pos[k + j]! += this.vel[k + j]! * dt;
      if (this.pos[k + 1]! < 0.03) { this.pos[k + 1] = 0.03; this.vel[k] = this.vel[k + 2] = 0; }
    }
    this.points.geometry.getAttribute('position').needsUpdate = true;
    this.points.geometry.getAttribute('color').needsUpdate = true;
    for (const t of this.tracers) {
      if (t.life <= 0) continue;
      t.life -= dt;
      (t.mesh.material as MeshBasicMaterial).opacity = Math.max(0, t.life / 0.09);
      t.mesh.visible = t.life > 0;
    }
    for (const b of this.blasts) {
      if (b.life <= 0) continue;
      b.life -= dt;
      const f = 1 - Math.max(0, b.life) / 0.35;
      b.mesh.scale.setScalar(0.4 + f * 2.8);
      b.mesh.material.opacity = 0.8 * (1 - f);
      b.mesh.visible = b.life > 0;
    }
    const n = Math.floor(FLAKES * this.density);
    this.snow.geometry.setDrawRange(0, n);
    for (let i = 0; i < n; i++) {
      const y = i * 3 + 1;
      this.flake[y]! -= dt * (0.9 + (i % 7) * 0.12);
      this.flake[i * 3]! += Math.sin(i + this.flake[y]!) * dt * 0.3;
      if (this.flake[y]! < 0) this.flake[y] = 14;
      // Snow falls in a box around the camera, so large levels need no more of it.
      const x = i * 3;
      const z = x + 2;
      if (this.flake[x]! < eye.x - 28) this.flake[x]! += 56; else if (this.flake[x]! > eye.x + 28) this.flake[x]! -= 56;
      if (this.flake[z]! < eye.z - 22) this.flake[z]! += 44; else if (this.flake[z]! > eye.z + 22) this.flake[z]! -= 44;
      if (this.flake[y]! < 3.4 && this.arena && underRoof(this.arena, this.flake[x]!, this.flake[z]!)) this.flake[y] = 14;
    }
    this.snow.geometry.getAttribute('position').needsUpdate = true;
  }

  clear(): void {
    this.life.fill(0);
    for (let i = 0; i < MAX; i++) this.pos[i * 3 + 1] = -1000;
    for (const t of [...this.tracers, ...this.blasts]) { t.life = 0; t.mesh.visible = false; }
  }
}
