// usage: node tools/node/contact-sheet.mjs <out.png> <pack> <name[:clip]>...
// Renders local GLBs side by side (camera looks along -Z from front-right) to check them before integration.
import { chromium } from '@playwright/test';
import { readFileSync, existsSync } from 'node:fs';
const [out, pack, ...names] = process.argv.slice(2);
const b = await chromium.launch();
const cols = Math.min(6, names.length), rows = Math.ceil(names.length / cols);
const p = await b.newPage({ viewport: { width: cols * 230, height: rows * 250 } });
p.on('pageerror', (e) => console.log('pageerror', e.message));
await p.route('http://sheet/**', (r) => {
  const path = decodeURIComponent(new URL(r.request().url()).pathname);
  if (path === '/') return r.fulfill({ contentType: 'text/html', body: `<body style="margin:0;font:14px sans-serif;background:#bcd"><script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js","three/addons/":"/node_modules/three/examples/jsm/"}}</script><div id=g style="display:grid;grid-template-columns:repeat(${cols},230px)"></div></body>` });
  const f = path.startsWith('/node_modules') ? '.' + path : `assets-src/${pack}/x/Models/GLB format${path}`;
  if (!existsSync(f)) return r.fulfill({ status: 404 });
  const ct = f.endsWith('js') ? 'text/javascript' : f.endsWith('png') ? 'image/png' : 'model/gltf-binary';
  return r.fulfill({ contentType: ct, body: readFileSync(f) });
});
await p.goto('http://sheet/');
await p.addScriptTag({ type: 'module', content: `
import * as T from 'three'; import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
const rd = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); rd.setSize(230, 225);
for (const spec of ${JSON.stringify(names)}) {
  const [n, clip] = spec.split(':'); const g = await new GLTFLoader().loadAsync('/' + n + '.glb');
  const s = new T.Scene(); s.background = new T.Color(0xccddee); s.add(new T.HemisphereLight(0xffffff, 0x888888, 3)); const d = new T.DirectionalLight(0xffffff, 2); d.position.set(3, 5, 4); s.add(d, g.scene, new T.AxesHelper(0.5));
  if (clip) { const m = new T.AnimationMixer(g.scene); const c = g.animations.find(a => a.name === clip); m.clipAction(c).play(); m.setTime(c.duration * 0.5); }
  const box = new T.Box3().setFromObject(g.scene), c = box.getCenter(new T.Vector3()), r = box.getSize(new T.Vector3()).length();
  const cam = new T.PerspectiveCamera(35, 230 / 225, 0.01, 100); cam.position.copy(c).add(new T.Vector3(0.9, 0.5, 1).normalize().multiplyScalar(r * 1.7)); cam.lookAt(c); rd.render(s, cam);
  const div = document.createElement('div'); div.innerHTML = '<img src="' + rd.domElement.toDataURL() + '" style="display:block">' + spec; document.getElementById('g').append(div);
} window.done = true;` });
await p.waitForFunction('window.done', null, { timeout: 30000 });
await p.screenshot({ path: out });
await b.close();
