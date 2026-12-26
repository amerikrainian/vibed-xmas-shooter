import { devices, expect, test, type Browser, type Page } from '@playwright/test';
import { open, playing, shown, state } from './helpers';

const fresh = async (browser: Browser, name = ''): Promise<Page> => {
  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  await context.addInitScript((n) => { localStorage.setItem('arena-settings-v1', JSON.stringify({ quality: 'low', difficulty: 'easy', volume: 0.1, name: n })); }, name);
  return context.newPage();
};
const connected = (p: Page): Promise<void> => expect.poll(async () => (await state(p)).status?.link, { timeout: 20_000 }).toBe('connected');
const leave = async (leaver: Page, other: Page): Promise<void> => {
  await leaver.keyboard.press('Escape');
  await leaver.click('#leave');
  await shown(other, 'message');
  await other.click('[data-screen=message] [data-go=main]');
};

test('two players join by code once, and afterwards by choosing each other in either order or at once', async ({ browser }) => {
  const [ada, bo] = [await fresh(browser, 'Ada'), await fresh(browser, 'Bo')];
  const bad = [...await open(ada), ...await open(bo)];
  await expect(ada.locator('#friends-row')).toBeHidden();
  await ada.click('#host');
  await shown(ada, 'lobby');
  const code = await ada.locator('#lobby-code').innerText();
  expect(code).toMatch(/^\d( \d){5}$/);
  // Typed on a number pad: the last digit joins.
  await bo.locator('#join-code').pressSequentially(code.replaceAll(' ', ''));
  await Promise.all([playing(ada), playing(bo)]);
  await leave(bo, ada);

  await expect(ada.locator('#friend-play')).toHaveText('Play with Bo');
  await expect(bo.locator('#friend-play')).toHaveText('Play with Ada');
  await bo.click('#friend-play');
  await expect(bo.locator('#lobby-title')).toHaveText('Waiting for Ada');
  await expect(bo.locator('#lobby-invite')).toBeHidden();
  await ada.click('#friend-play');
  await Promise.all([playing(ada), playing(bo)]);
  await leave(ada, bo);

  // After a reload, and both at the same moment.
  await Promise.all([ada.reload(), bo.reload()]);
  // Loading can take a while on a busy machine, so wait for it as open() does.
  await Promise.all([ada, bo].map((p) => p.waitForFunction(() => '__arena' in window)));
  await Promise.all([ada.click('#friend-play'), bo.click('#friend-play')]);
  await Promise.all([connected(ada), connected(bo)]);
  await leave(bo, ada);

  await ada.click('#open-friends');
  await expect(ada.locator('#friends-list li')).toHaveCount(1);
  await ada.getByRole('button', { name: 'Forget Bo' }).click();
  await shown(ada, 'main');
  await expect(ada.locator('#friends-row')).toBeHidden();
  expect(bad).toEqual([]);
});

test('an invitation on the clipboard joins with one press', async ({ browser }) => {
  const [host, guest] = [await fresh(browser), await fresh(browser)];
  await open(host);
  await open(guest);
  await guest.evaluate(() => navigator.clipboard.writeText('nothing here'));
  await guest.click('#paste-join');
  await expect(guest.locator('#message-title')).toHaveText('Nothing to join');
  await guest.click('[data-screen=message] [data-go=main]');
  await host.click('#host');
  await shown(host, 'lobby');
  const link = await host.inputValue('#room-link');
  await guest.bringToFront();
  await guest.evaluate((l) => navigator.clipboard.writeText(`Play with me: ${l}`), link);
  await guest.click('#paste-join');
  await Promise.all([connected(host), connected(guest)]);
});

test('an iPhone browser tab explains the Home Screen, and others do not', async ({ browser, page }) => {
  await open(page);
  await expect(page.locator('#open-install')).toBeHidden();
  const { viewport, userAgent } = devices['iPhone 15 landscape']!;
  const phone = await (await browser.newContext({ viewport, userAgent, hasTouch: true })).newPage();
  await open(phone, '#room=123456');
  await expect(phone.locator('#invite-code')).toHaveText('1 2 3 4 5 6');
  await expect(phone.locator('#invite-install')).toBeVisible();
  await phone.tap('[data-screen=invite] [data-go=main]');
  await phone.tap('#open-install');
  await shown(phone, 'install');
  await phone.tap('[data-screen=install] [data-back]');
  await shown(phone, 'main');
  const manifest = await phone.evaluate(async () => {
    const url = document.querySelector<HTMLLinkElement>('link[rel=manifest]')!.href;
    const m = (await (await fetch(url)).json()) as { start_url: string; icons: { src: string }[] };
    const icons = [document.querySelector<HTMLLinkElement>('link[rel=apple-touch-icon]')!.href, ...m.icons.map((i) => new URL(i.src, url).href)];
    return { start: new URL(m.start_url, url).pathname, types: await Promise.all(icons.map(async (i) => (await fetch(i)).headers.get('content-type'))) };
  });
  expect(manifest).toEqual({ start: '/vibed-xmas-shooter/', types: Array(4).fill('image/png') });
});
