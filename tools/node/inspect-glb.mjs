// usage: node tools/node/inspect-glb.mjs <pack> <name-regex>...
// Reads "assets-src/<pack>/x/Models/GLB format" and prints bounds, triangle count, nodes and clips.
import { readdirSync } from 'node:fs';
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const v = (a) => a.map((n) => +n.toFixed(2)).join(',');
const [pack, ...pats] = process.argv.slice(2);
const dir = `assets-src/${pack}/x/Models/GLB format/`;
const match = (n) => pats.some((p) => new RegExp('^(' + p + ')\\.glb$').test(n));
for (const f of readdirSync(dir).filter(match)) {
  const r = (await io.read(dir + f)).getRoot();
  const b = getBounds(r.listScenes()[0]);
  let t = 0;
  for (const m of r.listMeshes())
    for (const p of m.listPrimitives()) t += (p.getIndices() ?? p.getAttribute('POSITION')).getCount() / 3;
  const clips = r.listAnimations().map((a) => a.getName());
  console.log(`${f} min ${v(b.min)} max ${v(b.max)} tris ${t} skins ${r.listSkins().length}`);
  if (clips.length) console.log('  nodes', r.listNodes().map((n) => n.getName()).join(' '), '\n  clips', clips.join(' '));
}
