import { expect, test } from '@playwright/test';
import { open, playing, shown } from './helpers';

const title = '#message-title';
test('explains invalid and missing rooms', async ({ page }) => {
  await open(page, '#room=nope!');
  await expect(page.locator(title)).toHaveText('That is not a valid room');
  await page.click('[data-screen=message] [data-go=main]');
  await page.fill('#join-code', 'xy');
  await page.click('#join-form button');
  await expect(page.locator(title)).toHaveText('That is not a valid room');
  await page.click('[data-screen=message] [data-go=main]');
  await page.fill('#join-code', 'zzzzzzzz');
  await page.click('#join-form button');
  await expect(page.locator(title)).toHaveText('Room not found', { timeout: 15_000 });
});

test('explains an unreachable broker, and bot matches still work', async ({ page }) => {
  await open(page, '', 9);
  await page.click('#host');
  await shown(page, 'message');
  await expect(page.locator(title)).toHaveText('Could not reach the matchmaking service');
  await page.click('[data-screen=message] [data-go=main]');
  await page.click('#play-bot');
  await playing(page);
});

test('loads everything from its own folder under the Pages base path', async ({ page }) => {
  const urls: string[] = [];
  page.on('request', (r) => urls.push(r.url()));
  const bad = await open(page);
  await page.click('#play-bot');
  await playing(page);
  await expect.poll(() => urls.filter((u) => u.endsWith('.mp3')).length).toBe(26);
  await page.waitForTimeout(300);
  expect(bad).toEqual([]);
  for (const u of urls.filter((x) => x.startsWith('http'))) expect(u).toContain('localhost:4173/vibed-xmas-shooter/');
  expect(await page.evaluate(() => window.__arena.state().missing)).toEqual([]);
});
