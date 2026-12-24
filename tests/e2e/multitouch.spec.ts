import { expect, test } from '@playwright/test';
import { open, playing, state } from './helpers';

test('three real fingers move, aim and fire at the same time', async ({ page }) => {
  await open(page);
  await page.tap('#play-bot');
  await playing(page);
  const a = await state(page);
  const cdp = await page.context().newCDPSession(page);
  const f = (await page.locator('[data-act=fire]').boundingBox())!;
  const fire = { id: 3, x: f.x + 40, y: f.y + 40 };
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: { id: number; x: number; y: number }[]): Promise<unknown> => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const move = { id: 1, x: 140, y: 260 };
  const look = { id: 2, x: 520, y: 120 };
  await send('touchStart', [move]);
  await send('touchStart', [move, look]);
  await send('touchStart', [move, look, fire]);
  for (let i = 1; i <= 20; i++) {
    await send('touchMove', [{ ...move, y: 260 - Math.min(56, i * 6) }, { ...look, x: 520 + i * 4 }, fire]);
    await page.waitForTimeout(25);
  }
  const b = await state(page);
  await send('touchEnd', []);
  expect(Math.hypot(b.view!.self.x - a.view!.self.x, b.view!.self.z - a.view!.self.z)).toBeGreaterThan(0.5);
  expect(b.look.yaw).not.toBeCloseTo(a.look.yaw, 1);
  expect(b.view!.self.mag[0]).toBeLessThan(23);

  // Dragging from the fire button aims while it fires.
  await send('touchStart', [fire]);
  await send('touchMove', [{ ...fire, x: fire.x - 60 }]);
  await page.waitForTimeout(100);
  const c = await state(page);
  await send('touchEnd', []);
  expect(c.look.yaw).not.toBeCloseTo(b.look.yaw, 1);
  await page.waitForTimeout(100);
  const d = (await state(page)).view!.self.mag[0];
  await page.waitForTimeout(300);
  expect((await state(page)).view!.self.mag[0]).toBe(d);
});
