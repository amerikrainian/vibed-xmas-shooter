import { expect, test } from '@playwright/test';
import { drive, finishMatch, open, playing, shown, state } from './helpers';

test('completes a bot match with mouse and keyboard, then a rematch starts', async ({ page }) => {
  const bad = await open(page);
  await page.click('#play-bot');
  await playing(page);
  await drive(page, 'desktop');
  await finishMatch(page, 2);
  await page.click('#rematch');
  await expect.poll(async () => (await state(page)).view?.phase).toBe('countdown');
  expect((await state(page)).view!.self.kills).toBe(0);
  expect(bad).toEqual([]);
});

test('real keyboard and mouse input moves, turns, fires, switches and pauses', async ({ page }) => {
  const bad = await open(page);
  await page.click('#play-bot');
  await playing(page);
  const a = await state(page);
  expect(a.audio).toBe(true);
  await page.mouse.move(600, 350);
  await page.mouse.move(700, 340, { steps: 4 });
  await page.keyboard.down('w');
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  await page.keyboard.up('w');
  await page.keyboard.press('2');
  await page.waitForTimeout(100);
  const b = await state(page);
  expect(b.look.yaw).not.toBeCloseTo(a.look.yaw, 2);
  expect(Math.hypot(b.view!.self.x - a.view!.self.x, b.view!.self.z - a.view!.self.z)).toBeGreaterThan(0.5);
  expect(b.view!.self.mag[0]).toBeLessThan(24);
  expect(b.view!.self.weapon).toBe(1);
  await page.keyboard.press('Escape');
  await shown(page, 'pause');
  const c = (await state(page)).view!;
  await page.waitForTimeout(500);
  expect((await state(page)).view).toEqual(c);
  await page.click('#resume');
  await page.waitForTimeout(300);
  expect((await state(page)).screen).toBeNull();
  expect(bad).toEqual([]);
});

test('the sim runs at the same speed whatever the frame rate', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const raf = window.requestAnimationFrame.bind(window);
    let n = 0;
    // Drop three frames out of four: about 15 fps.
    const slow = (f: FrameRequestCallback): number => raf((t) => { if (++n % 4 === 0) f(t); else slow(f); });
    window.requestAnimationFrame = slow;
  });
  await page.click('#play-bot');
  await playing(page);
  const at = (): Promise<{ t: number; tick: number }> => page.evaluate(() => ({ t: performance.now(), tick: (window.__arena as unknown as { game: { session: { world: { tick: number } } } }).game.session.world.tick }));
  const a = await at();
  await page.waitForTimeout(2000);
  const b = await at();
  expect((b.tick - a.tick) / ((b.t - a.t) / 1000)).toBeGreaterThan(54);
  expect((b.tick - a.tick) / ((b.t - a.t) / 1000)).toBeLessThan(66);
});

test('recovers from a lost WebGL context', async ({ page }) => {
  await open(page);
  await page.click('#play-bot');
  await playing(page);
  await page.evaluate(() => { window.__arena.renderer.gl.forceContextLoss(); });
  await expect(page.locator('#overlay')).toBeVisible();
  await page.evaluate(() => { window.__arena.renderer.gl.forceContextRestore(); });
  await expect(page.locator('#overlay')).toBeHidden();
  await page.click('#resume');
  await page.waitForTimeout(500);
  const s = await state(page);
  expect(s.triangles).toBeGreaterThan(100);
});

test('settings are kept, and work from the keyboard', async ({ page }) => {
  await open(page);
  await page.click('#open-settings');
  await page.locator('#s-fov').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#s-fov')).toHaveValue('81');
  await page.selectOption('#s-quality', 'high');
  await page.reload();
  await page.click('#open-settings');
  await expect(page.locator('#s-fov')).toHaveValue('81');
  await expect(page.locator('#s-quality')).toHaveValue('high');
});
