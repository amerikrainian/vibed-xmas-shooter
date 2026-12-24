import {
  BoxGeometry, CanvasTexture, Color, Float32BufferAttribute, Group, Matrix4, Mesh, MeshLambertMaterial, PlaneGeometry, Quaternion, RepeatWrapping,
  SRGBColorSpace, Vector3, type BufferGeometry, type MeshStandardMaterial,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ARENA, type Box, type Solid } from '../sim/arena';
import type { Assets, ModelName } from './assets';

const UP = new Vector3(0, 1, 0);

/** Collects static pieces and turns them into a handful of merged meshes. */
class Builder {
  private readonly kit: BufferGeometry[] = [];
  private readonly plain: BufferGeometry[] = [];
  private map: MeshLambertMaterial | null = null;
  constructor(private readonly assets: Assets) {}

  box(b: Box, color: number): void {
    const g = new BoxGeometry(b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0).toNonIndexed();
    g.translate((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2);
    const c = new Color(color);
    const n = g.getAttribute('position').count;
    g.setAttribute('color', new Float32BufferAttribute(Array.from({ length: n }, () => [c.r, c.g, c.b]).flat(), 3));
    g.deleteAttribute('uv');
    this.plain.push(g);
  }

  private geometry(name: ModelName): BufferGeometry | null {
    const m = this.assets.geometry(name);
    if (!m) return null;
    this.map ??= new MeshLambertMaterial({ map: (m.material as MeshStandardMaterial).map });
    return m.geometry;
  }

  /** Places a model by its base centre. */
  put(name: ModelName, x: number, y: number, z: number, scale: number | Vector3, yaw = 0): boolean {
    const g = this.geometry(name);
    if (!g) return false;
    g.computeBoundingBox();
    const b = g.boundingBox!;
    g.translate(-(b.min.x + b.max.x) / 2, -b.min.y, -(b.min.z + b.max.z) / 2);
    const s = typeof scale === 'number' ? new Vector3(scale, scale, scale) : scale;
    this.kit.push(g.applyMatrix4(new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(UP, yaw), s)));
    return true;
  }

  /** Stretches a model to fill a box exactly; `turn` lays its length along Z. */
  fit(name: ModelName, b: Box, turn = false): boolean {
    const g = this.geometry(name);
    if (!g) return false;
    if (turn) g.rotateY(Math.PI / 2);
    g.computeBoundingBox();
    const m = g.boundingBox!;
    g.translate(-m.min.x, -m.min.y, -m.min.z);
    g.scale((b.x1 - b.x0) / (m.max.x - m.min.x), (b.y1 - b.y0) / (m.max.y - m.min.y), (b.z1 - b.z0) / (m.max.z - m.min.z));
    this.kit.push(g.translate(b.x0, b.y0, b.z0));
    return true;
  }

  build(): Mesh[] {
    const out: Mesh[] = [];
    if (this.kit.length > 0 && this.map) out.push(new Mesh(mergeGeometries(this.kit), this.map));
    if (this.plain.length > 0) out.push(new Mesh(mergeGeometries(this.plain), new MeshLambertMaterial({ vertexColors: true })));
    for (const m of out) { m.castShadow = true; m.receiveShadow = true; m.matrixAutoUpdate = false; }
    return out;
  }
}

/** Splits the longer side of a box into pieces of roughly `size`. */
function* slices(b: Box, size: number): Generator<{ part: Box; alongZ: boolean; i: number }> {
  const alongZ = b.z1 - b.z0 > b.x1 - b.x0;
  const len = alongZ ? b.z1 - b.z0 : b.x1 - b.x0;
  const n = Math.max(1, Math.round(len / size));
  for (let i = 0; i < n; i++) {
    const a = (len * i) / n;
    const c = (len * (i + 1)) / n;
    yield { i, alongZ, part: alongZ ? { ...b, z0: b.z0 + a, z1: b.z0 + c } : { ...b, x0: b.x0 + a, x1: b.x0 + c } };
  }
}

const WOOD = 0xb0673f;
const DARK_WOOD = 0x8a4c2d;

function deck(b: Builder, s: Box): void {
  const nx = Math.max(1, Math.round((s.x1 - s.x0) / 1.25));
  const nz = Math.max(1, Math.round((s.z1 - s.z0) / 1.25));
  const dx = (s.x1 - s.x0) / nx;
  const dz = (s.z1 - s.z0) / nz;
  for (let i = 0; i < nx; i++)
    for (let k = 0; k < nz; k++)
      b.fit('floor-wood-snow', { x0: s.x0 + i * dx, x1: s.x0 + (i + 1) * dx, z0: s.z0 + k * dz, z1: s.z0 + (k + 1) * dz, y0: s.y1 - 0.12, y1: s.y1 + 0.02 });
}

function dress(b: Builder, s: Solid, i: number): void {
  const core = (color: number, inset = 0): void => { b.box({ x0: s.x0 + inset, x1: s.x1 - inset, y0: s.y0, y1: s.y1 - inset, z0: s.z0 + inset, z1: s.z1 - inset }, color); };
  switch (s.kind) {
    case 'slab': core(DARK_WOOD, 0.03); deck(b, s); return;
    case 'balcony': {
      core(DARK_WOOD, 0.06);
      deck(b, s);
      const t = 0.3;
      for (const side of [{ ...s, z1: s.z0 + t }, { ...s, z0: s.z1 - t }, s.x0 < 0 ? { ...s, x0: s.x1 - t } : { ...s, x1: s.x0 + t }])
        for (const { part, alongZ, i: n } of slices({ ...side, y1: s.y1 - 0.1 }, 2.5)) b.fit(n % 2 === 1 ? 'cabin-window-a' : 'cabin-wall', part, alongZ);
      return;
    }
    case 'pillar':
      for (let n = 0; n < 6; n++) {
        const h = (s.y1 - s.y0) / 6;
        b.box({ ...s, y0: s.y0 + n * h, y1: s.y0 + (n + 1) * h }, n % 2 === 0 ? 0xd9434a : 0xf7f7f7);
      }
      return;
    case 'stair': core(WOOD, 0.02); deck(b, s); return;
    case 'lowwall':
      for (const { part, alongZ } of slices(s, 1.5)) if (!b.fit('cabin-wall-low', part, alongZ)) b.box(part, WOOD);
      return;
    case 'rock': if (!b.fit('rocks-large', { x0: s.x0 - 0.2, x1: s.x1 + 0.2, y0: 0, y1: s.y1 + 0.5, z0: s.z0 - 0.2, z1: s.z1 + 0.2 })) core(0x7a7f95); return;
    case 'present':
      // The lid is at 0.42 of the model's 0.57 (or 0.47) height; the bow sticks out above the solid part.
      if (!b.fit(i % 4 < 2 ? 'present-a-cube' : 'present-b-cube', { ...s, y1: s.y0 + (s.y1 - s.y0) * (i % 4 < 2 ? 1.36 : 1.12) })) core(0x2f7d5b);
      return;
    case 'snowman': if (!b.put('snowman-hat', (s.x0 + s.x1) / 2, 0, (s.z0 + s.z1) / 2, 1.8, s.x0 > 0 ? -2.4 : 0.7)) core(0xffffff); return;
    case 'tree': if (!b.put('tree-decorated-snow', (s.x0 + s.x1) / 2, 0, (s.z0 + s.z1) / 2, 2)) core(0x2f7d5b); return;
  }
}

/** Soft speckled snow, drawn at start-up. */
function snowTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#e9f1f8';
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 900; i++) {
    const r = 1 + Math.random() * 10;
    g.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.18)' : 'rgba(170,195,220,0.10)';
    g.beginPath();
    g.ellipse(Math.random() * 256, Math.random() * 256, r, r * 0.6, 0, 0, 7);
    g.fill();
  }
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.colorSpace = SRGBColorSpace;
  t.repeat.set(12, 12);
  return t;
}

export function buildArena(assets: Assets): Group {
  const root = new Group();
  const { hx, hz } = ARENA;
  const ground = new Mesh(new PlaneGeometry(120, 120).rotateX(-Math.PI / 2), new MeshLambertMaterial({ map: snowTexture() }));
  ground.receiveShadow = true;
  root.add(ground);

  const b = new Builder(assets);
  ARENA.solids.forEach((s, i) => { dress(b, s, i); });

  // Boundary walls, just outside the playable area.
  const H = 2.8;
  for (const wall of [
    { x0: -hx, x1: hx, z0: -hz - 0.4, z1: -hz, y0: 0, y1: H }, { x0: -hx, x1: hx, z0: hz, z1: hz + 0.4, y0: 0, y1: H },
    { x0: -hx - 0.4, x1: -hx, z0: -hz, z1: hz, y0: 0, y1: H }, { x0: hx, x1: hx + 0.4, z0: -hz, z1: hz, y0: 0, y1: H },
  ])
    for (const { part, alongZ } of slices(wall, 2.5)) if (!b.fit('cabin-wall', part, alongZ)) b.box(part, WOOD);

  // Decoration outside the walls and flat paving inside, none of which collides.
  for (let i = 0; i < 44; i++) {
    const a = (i / 44) * Math.PI * 2;
    const j = Math.sin(i * 12.9) * 0.5 + 0.5;
    b.put(i % 3 === 0 ? 'tree-snow-a' : 'tree-snow-b', Math.cos(a) * (hx + 5 + j * 7), 0, Math.sin(a) * (hz + 5 + j * 7), 2.6 + j * 1.8, i);
  }
  for (const s of [1, -1]) {
    for (const x of [-16, -8, 0, 8, 16]) {
      const w = 2.6;
      b.fit('lights-colored', { x0: x - w / 2, x1: x + w / 2, y0: H - 0.75, y1: H + 0.05, z0: s * (hz - 0.08) - 0.05, z1: s * (hz - 0.08) + 0.05 });
    }
    for (const x of [-12, 12]) b.put('lantern', x, H, s * (hz + 0.2), 0.8);
    for (const z of [-2.6, 2.6]) b.put('nutcracker', s * 19.4, 3, z, 1.1, s > 0 ? -Math.PI / 2 : Math.PI / 2);
    b.put('snow-pile', s * 19, 0, s * -13.2, 2.2, s);
    b.put('snow-pile', s * -4.5, 0, s * 13.3, 1.8, s * 2);
  }
  for (let x = -7; x < 7; x += 1.4)
    for (const z of [-9.2, 0, 9.2])
      if (z === 0 || Math.abs(x + 0.7) < 3) b.fit('floor-stone', { x0: x, x1: x + 1.3, y0: 0, y1: 0.03, z0: z - 0.65, z1: z + 0.65 });
  root.add(...b.build());
  return root;
}
