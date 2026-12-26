// usage: npm run build && node tools/node/shots.mjs [name-filter]
// Screenshots of every screen at desktop and phone sizes into screenshots/, plus a check for overlapping or clipped controls.
import { preview } from 'vite';
import { chromium, devices } from '@playwright/test';
import { mkdirSync } from 'node:fs';
const filter = process.argv[2] ?? '';
const server = await preview({ preview: { port: 4199, strictPort: false }, logLevel: 'error' });
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ args: ['--use-angle=d3d11', '--enable-gpu'] });
mkdirSync('screenshots', { recursive: true });
const phone = (width, height) => ({ ...devices['Pixel 7 landscape'], viewport: { width, height }, screen: { width, height }, defaultBrowserType: undefined });
const sizes = { desktop: { viewport: { width: 1280, height: 720 } }, phone: phone(844, 390), small: phone(667, 325), portrait: phone(390, 760) };
let problems = 0;

async function check(page, label) {
  const found = await page.evaluate(() => {
    const out = [];
    const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return !e.closest('[hidden]') && s.display !== 'none' && r.width > 0 && r.height > 0; };
    const items = [...document.querySelectorAll('.pad, #score, #stats > div, #ping, #feed div')].filter(vis).filter((e) => e.textContent.trim() || e.matches('.pad'));
    const name = (e) => e.id || e.dataset.act || e.className || e.textContent;
    items.forEach((a, i) => items.slice(i + 1).forEach((b) => {
      const p = a.getBoundingClientRect(), q = b.getBoundingClientRect();
      if (p.left < q.right && p.right > q.left && p.top < q.bottom && p.bottom > q.top) out.push(`${name(a)} overlaps ${name(b)}`);
    }));
    for (const e of [...items, ...[...document.querySelectorAll('section:not([hidden]) :is(button, input, h1, select)')].filter(vis)]) {
      const r = e.getBoundingClientRect();
      const scroll = e.closest('#screens');
      if (r.left < 0 || r.right > innerWidth + 0.5 || (!scroll && (r.top < 0 || r.bottom > innerHeight + 0.5))) out.push(`${name(e)} is clipped`);
      if (e.matches('button, .pad') && (r.width < 48 || r.height < 47.9)) out.push(`${name(e)} is only ${r.width}x${r.height}`);
    }
    const s = document.querySelector('#screens');
    if (s.scrollHeight > s.clientHeight + 1) out.push(`(menu scrolls: ${s.scrollHeight} of ${s.clientHeight})`);
    return out;
  });
  for (const f of found) { console.log(label, f); if (!f.startsWith('(')) problems++; }
}

await Promise.all(Object.entries(sizes).filter(([n]) => n.includes(filter)).map(async ([name, opts]) => {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => { problems++; console.log(name, 'page error', e.message); });
  page.on('response', (r) => { if (r.status() >= 400) { problems++; console.log(name, r.status(), r.url()); } });
  const shot = async (n) => { await check(page, `${name}-${n}`); await page.screenshot({ path: `screenshots/${name}-${n}.png` }); };
  const press = (sel) => (opts.hasTouch ? page.tap(sel) : page.click(sel));
  await page.goto(`${base}?debug&map=0`);
  await page.waitForSelector('[data-screen=main]:not([hidden])');
  await page.waitForTimeout(400);
  await shot('menu');
  for (const s of ['settings', 'help']) { await press(`#open-${s}`); await shot(s); await press(`[data-screen=${s}] [data-back]`); }
  await page.selectOption('#players', '8'); await page.selectOption('#teams', 'two'); await shot('menu8');
  if (name !== 'portrait') {
    await press('#play-bot');
    await page.waitForFunction(() => window.__arena.state().view?.phase === 'playing');
    // A line-up of everyone else, seen from a few metres away.
    await page.evaluate(() => { const g = window.__arena.game; g.speed = 0.1; g.session.world.players.forEach((p, i) => Object.assign(p, i === 0 ? { x: -4, y: 0, z: -6.5 } : { x: -8.2 + i * 1.05, y: 0, z: -11.5, yaw: Math.PI, alive: true, protect: 0, vx: 0, vz: 0 })); g.input.yaw = 0; g.input.pitch = -0.05; });
    await page.waitForTimeout(400); await shot('eight');
    if (opts.hasTouch) await press('[data-act=menu]'); else await page.keyboard.press('Escape');
    await page.waitForSelector('[data-screen=pause]:not([hidden])'); await shot('pause8');
    console.log(name, 'eight', JSON.stringify(await page.evaluate(() => { const s = window.__arena.state(); return { calls: s.calls, triangles: s.triangles }; })));
    await press('#leave');
  }
  await page.selectOption('#players', '2');
  await press('#play-bot');
  await page.waitForTimeout(1200);
  if (name === 'portrait') await page.screenshot({ path: 'screenshots/portrait-rotate.png' });
  if (name !== 'portrait') {
    await shot('countdown');
    await page.waitForFunction(() => window.__arena.state().view?.phase === 'playing');
    // Staged views: the pose is written straight into the local sim.
    const pose = (p, f, w = 0) => page.evaluate(([p, f, w]) => {
      const g = window.__arena.game; const [a, b] = g.session.world.players;
      Object.assign(a, { x: p[0], y: p[1], z: p[2], vx: 0, vz: 0, hp: 72, alive: true }); Object.assign(b, { x: f[0], y: f[1], z: f[2], vx: 3, vz: 0, alive: true, yaw: p[3] + Math.PI, protect: 0, grounded: true });
      g.input.yaw = p[3]; g.input.pitch = p[4]; g.input.weapon = w; g.speed = 0.1;
    }, [p, f, w]);
    await pose([0, 0, 12, 0, 0.02], [2, 0, 5.5]); await page.waitForTimeout(700); await shot('ground');
    await pose([-16, 3, 0.5, -Math.PI / 2, -0.12], [-9, 3, 0], 1); await page.waitForTimeout(900); await shot('upper');
    await pose([-18.5, 0, 12, -0.9, 0.02], [-14, 0, 9], 2); await page.waitForTimeout(900); await shot('corner');
    await page.evaluate(() => { window.__arena.game.session.world.players[1].hp = 5; });
    if (opts.hasTouch) await press('[data-act=menu]'); else await page.keyboard.press('Escape');
    await page.waitForSelector('[data-screen=pause]:not([hidden])');
    await shot('pause');
    await press('#resume');
    await page.evaluate(() => { const w = window.__arena.game.session.world; w.scores[0] = 9; w.scores[1] = 7; window.__arena.game.speed = 1; Object.assign(w.players[1], { alive: false, respawn: 9999 }); w.phase = 'over'; w.winner = 0; });
    await page.waitForSelector('[data-screen=over]:not([hidden])');
    await shot('over');
    console.log(name, JSON.stringify(await page.evaluate(() => { const s = window.__arena.state(); return { calls: s.calls, triangles: s.triangles, missing: s.missing, audio: s.audio, device: s.device, quality: s.quality }; })));
  }
  await ctx.close();
}));
await browser.close();
await server.close();
console.log(problems === 0 ? 'no layout problems' : `${problems} problems`);
process.exit(problems === 0 ? 0 : 1);
