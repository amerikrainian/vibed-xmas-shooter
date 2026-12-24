import { expect, test } from '@playwright/test';
import { drive, finishMatch, open, playing, shown, state } from './helpers';

test('completes a bot match using only touch', async ({ page }) => {
  const bad = await open(page);
  await page.tap('#play-bot');
  await playing(page);
  expect((await state(page)).device).toBe('touch');
  await drive(page, 'touch');
  await finishMatch(page, 2);
  expect(bad).toEqual([]);
});

test('touch controls are visible, large enough, and the menu button pauses', async ({ page }) => {
  await open(page);
  await page.tap('#play-bot');
  await playing(page);
  for (const act of ['fire', 'jump', 'reload', 'weapon', 'menu']) {
    const b = (await page.locator(`[data-act=${act}]`).boundingBox())!;
    const v = page.viewportSize()!;
    expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(48);
    expect(b.x >= 0 && b.y >= 0 && b.x + b.width <= v.width && b.y + b.height <= v.height).toBe(true);
  }
  const before = (await state(page)).weapon;
  await page.tap('[data-act=weapon]');
  expect((await state(page)).weapon).toBe((before + 1) % 3);
  await page.tap('[data-act=menu]');
  await shown(page, 'pause');
  expect(await page.evaluate(() => [scrollX, scrollY, visualViewport?.scale])).toEqual([0, 0, 1]);
});

test('asks to rotate in portrait, only during play', async ({ page }) => {
  const v = page.viewportSize()!;
  await open(page);
  await page.setViewportSize({ width: v.height, height: v.width });
  await expect(page.locator('#rotate')).toBeHidden();
  await page.tap('#play-bot');
  await expect(page.locator('#rotate')).toBeVisible();
  await page.setViewportSize(v);
  await expect(page.locator('#rotate')).toBeHidden();
});
