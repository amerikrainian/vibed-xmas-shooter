import { Mesh, SRGBColorSpace, type AnimationClip, type BufferGeometry, type Group, type Material, type MeshStandardMaterial } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export interface Model { scene: Group; clips: AnimationClip[] }
export const PACKS = {
  // One per player slot, chosen to differ in outline as well as in colour.
  'mini-characters': ['character-soldier', 'character-worker', 'character-alien', 'character-knight', 'character-male-b', 'character-male-c', 'character-female-b', 'character-male-d'],
  'blaster-kit': ['blaster-d', 'blaster-n', 'blaster-q', 'crate-small', 'grenade-a'],
  'holiday-kit': ['cabin-doorway', 'cabin-doorway-left', 'cabin-doorway-right', 'cabin-wall-wreath', 'bench', 'cabin-wall', 'cabin-window-a', 'cabin-wall-low', 'floor-wood-snow', 'floor-stone', 'tree-decorated-snow', 'tree-snow-a', 'tree-snow-b',
    'rocks-large', 'snowman-hat', 'present-a-cube', 'present-b-cube', 'lantern', 'lights-colored', 'gingerbread-man', 'snow-pile', 'nutcracker'],
} as const;
type Names = { [P in keyof typeof PACKS]: (typeof PACKS)[P][number] }[keyof typeof PACKS];
export type ModelName = Names;

export class Assets {
  readonly missing: string[] = [];
  private readonly models = new Map<ModelName, Model>();

  async load(progress: (done: number, total: number) => void): Promise<void> {
    const loader = new GLTFLoader();
    const jobs = Object.entries(PACKS).flatMap(([pack, names]) => names.map((n) => ({ pack, n })));
    let done = 0;
    await Promise.all(jobs.map(async ({ pack, n }) => {
      try {
        const g = await loader.loadAsync(`${import.meta.env.BASE_URL}assets/${pack}/${n}.glb`);
        this.models.set(n, { scene: g.scene, clips: g.animations });
      } catch {
        this.missing.push(n);
      }
      progress(++done, jobs.length);
    }));
    // The characters all use one texture, so one material will do.
    let shared: Material | null = null;
    for (const n of PACKS['mini-characters'])
      this.models.get(n)?.scene.traverse((o) => { if (o instanceof Mesh) o.material = shared ??= o.material as Material; });
  }
  get(n: ModelName): Model | null { return this.models.get(n) ?? null; }

  /** One static geometry for a whole model, in model space. */
  geometry(n: ModelName): { geometry: BufferGeometry; material: Material } | null {
    const m = this.get(n);
    if (!m) return null;
    m.scene.updateMatrixWorld(true);
    const parts: BufferGeometry[] = [];
    let material: Material | null = null;
    m.scene.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      const src = o.geometry as BufferGeometry;
      const g = (src.index ? src.toNonIndexed() : src.clone()).applyMatrix4(o.matrixWorld);
      for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
      parts.push(g);
      material ??= o.material as Material;
    });
    const geometry = parts.length > 0 ? mergeGeometries(parts) as BufferGeometry | null : null;
    if (!geometry || !material) return null;
    const map = (material as MeshStandardMaterial).map;
    if (map) map.colorSpace = SRGBColorSpace;
    return { geometry, material };
  }
}
