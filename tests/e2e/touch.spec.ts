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

test('the move stick rests above the bottom edge and is never drawn lower', async ({ page }) => {
  await open(page);
  await page.tap('#play-bot');
  await playing(page);
  const r = await page.evaluate(() => {
    const layer = document.getElementById('controls')!;
    const stick = document.getElementById('stick')!;
    const knob = document.getElementById('knob')!;
    const at = (): { x: number; y: number; shown: boolean; held: boolean; knob: string } => {
      const b = stick.getBoundingClientRect();
      return { x: b.x, y: b.y, shown: getComputedStyle(stick).display !== 'none', held: stick.classList.contains('held'), knob: knob.style.transform };
    };
    const touch = (type: string, x: number, y: number): void => { layer.dispatchEvent(new PointerEvent(type, { pointerId: 21, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, cancelable: true })); };
    const rest = at();
    touch('pointerdown', 200, innerHeight - 5);
    const low = at();
    touch('pointermove', 200, innerHeight - 5 - 28);
    const pushed = at();
    touch('pointerup', 200, innerHeight - 33);
    const after = at();
    touch('pointerdown', 200, 100);
    const high = at();
    touch('pointerup', 200, 100);
    return { rest, low, pushed, after, high, height: innerHeight };
  });
  expect(r.rest).toMatchObject({ shown: true, held: false });
  expect(r.height - r.rest.y).toBeGreaterThanOrEqual(105);
  // Landing low must not move the player by itself: the knob starts centred.
  expect(r.low).toMatchObject({ x: 200, y: r.rest.y, held: true, knob: 'translate(0px, 0px)' });
  expect(r.pushed.knob).toBe('translate(0px, -28px)');
  expect(r.after).toEqual(r.rest);
  expect(r.high).toMatchObject({ x: 200, y: 100, held: true });
});
