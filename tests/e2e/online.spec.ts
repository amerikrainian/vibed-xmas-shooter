import { devices, expect, test, type Browser, type Page } from '@playwright/test';
import { drive, open, playing, shown, state } from './helpers';

async function pair(browser: Browser, joinWith: 'desktop' | 'touch'): Promise<{ host: Page; guest: Page; bad: string[] }> {
  const host = await (await browser.newContext()).newPage();
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7 landscape']!;
  const pixel = { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch };
  const guest = await (await browser.newContext(joinWith === 'touch' ? pixel : {})).newPage();
  const bad = await open(host);
  await host.click('#host');
  await shown(host, 'lobby');
  const link = await host.inputValue('#room-link');
  expect(link).toMatch(/\/vibed-xmas-shooter\/#room=[a-z0-9]{8}$/);
  const bad2 = await open(guest, new URL(link).hash);
  await shown(guest, 'invite');
  if (joinWith === 'touch') await guest.tap('#invite-join'); else await guest.click('#invite-join');
  await Promise.all([playing(host), playing(guest)]);
  return { host, guest, bad: [...bad, ...bad2] };
}
const score = async (p: Page): Promise<readonly number[]> => (await state(p)).view!.scores;

for (const how of ['desktop', 'touch'] as const)
  test(`a ${how} page joins a desktop page by link and both register a kill`, async ({ browser }) => {
    const { host, guest, bad } = await pair(browser, how);
    await Promise.all([drive(host, 'desktop', 'easy'), drive(guest, how, 'hard')]);
    await guest.waitForFunction(() => (window.__arena.state().view?.self.kills ?? 0) > 0, null, { timeout: 60_000 });
    for (const p of [host, guest]) await p.evaluate(() => window.__stopDriver?.());
    await expect.poll(async () => JSON.stringify(await score(host)) === JSON.stringify(await score(guest)), { timeout: 5000 }).toBe(true);
    const s = await state(guest);
    expect(s.status).toMatchObject({ link: 'connected' });
    expect(s.device).toBe(how);
    expect(bad).toEqual([]);
  });

test('state channel neither orders nor retransmits', async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.addInitScript(() => {
    const made: unknown[] = [];
    Object.assign(window, { __channels: made });
    const old = RTCPeerConnection.prototype.createDataChannel;
    RTCPeerConnection.prototype.createDataChannel = function (...a) { const c = old.apply(this, a); made.push(c); return c; };
  });
  await open(page, '#room=aaaaaaaa');
  await page.click('#invite-join');
  await shown(page, 'message');
  const channels = await page.evaluate(() => (window as unknown as { __channels: RTCDataChannel[] }).__channels.map((c) => ({ label: c.label, ordered: c.ordered, maxRetransmits: c.maxRetransmits })));
  expect(channels).toContainEqual({ label: 'state', ordered: false, maxRetransmits: 0 });
});

test('pauses while one page is in the background, resumes, and reports leaving', async ({ browser }) => {
  const { host, guest } = await pair(browser, 'desktop');
  const setHidden = (p: Page, hidden: boolean): Promise<void> => p.evaluate((h) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await setHidden(guest, true);
  await expect(host.locator('#overlay-title')).toHaveText('Reconnecting');
  await expect(host.locator('#overlay-text')).toContainText('seconds');
  await setHidden(guest, false);
  await expect(host.locator('#overlay')).toBeHidden();
  await expect(guest.locator('#overlay')).toBeHidden();

  // The menu does not pause an online match.
  await guest.keyboard.press('Escape');
  await shown(guest, 'pause');
  const tick = (): Promise<number> => host.evaluate(() => (window.__arena as unknown as { game: { session: { world: { tick: number } } } }).game.session.world.tick);
  const t = await tick();
  await expect.poll(tick, { timeout: 10_000 }).toBeGreaterThan(t + 60);
  await guest.click('#leave');
  await shown(host, 'message');
  await expect(host.locator('#message-title')).toHaveText('Opponent left');
});

test('a bot fills the slot until a player joins', async ({ browser }) => {
  const host = await (await browser.newContext()).newPage();
  await open(host);
  await host.check('#fill-bot');
  await host.click('#host');
  await playing(host);
  await expect(host.locator('#foe-name')).toHaveText('Bot');
  await host.keyboard.press('Escape');
  await expect(host.locator('#pause-copy')).toBeVisible();
  const code = /room=(\w+)/.exec(await host.inputValue('#room-link'))![1]!;
  const guest = await (await browser.newContext()).newPage();
  await open(guest);
  await guest.fill('#join-code', code);
  await guest.click('#join-form button');
  await playing(guest);
  await expect(host.locator('#foe-name')).toHaveText('Opponent');
  const third = await (await browser.newContext()).newPage();
  await open(third, `#room=${code}`);
  await third.click('#invite-join');
  await expect(third.locator('#message-title')).toHaveText('Room is full', { timeout: 15_000 });
});

test('four pages share a team match: lobby, late joiner, leaving, and the host closing', async ({ browser }) => {
  const pages: Page[] = [];
  const bad: string[] = [];
  for (let i = 0; i < 4; i++) pages.push(await (await browser.newContext({ viewport: { width: 480, height: 300 } })).newPage());
  const [host, a, b, late] = pages as [Page, Page, Page, Page];
  bad.push(...await open(host, '', undefined, null));
  await host.selectOption('#players', '4');
  await host.selectOption('#teams', 'two');
  await host.click('#host');
  await shown(host, 'lobby');
  await expect(host.locator('#lobby-start')).toBeDisabled();
  const hash = new URL(await host.inputValue('#room-link')).hash;
  for (const p of [a, b]) {
    bad.push(...await open(p, hash));
    await p.click('#invite-join');
    await shown(p, 'lobby');
    await expect(p.locator('#lobby-start')).toBeHidden();
  }
  await expect(host.locator('#lobby-list li')).toHaveCount(3);
  await host.click('#lobby-start');
  await Promise.all([host, a, b].map(playing));
  for (const p of [host, a, b]) await expect.poll(async () => (await state(p)).screen).toBeNull();
  bad.push(...await open(late, hash));
  await late.click('#invite-join');
  await playing(late);
  await expect.poll(async () => (await state(a)).roster.map((s) => s.kind)).toEqual(['human', 'human', 'human', 'human']);
  expect((await Promise.all(pages.map(state))).map((s) => s.view!.slot)).toEqual([0, 1, 2, 3]);
  // Host and guests build the same level by themselves.
  const plan = (p: Page): Promise<string> => p.evaluate(() => JSON.stringify([window.__arena.state().view!.map, window.__arena.state().view!.arena.solids]));
  const plans = await Promise.all(pages.map(plan));
  expect(plans[0]!.length).toBeGreaterThan(5000);
  expect(new Set(plans).size).toBe(1);
  await b.keyboard.press('Escape');
  await expect(b.locator('#pause-scores tbody tr')).toHaveCount(4);
  await b.click('#leave');
  await expect.poll(async () => (await state(a)).roster[2]?.kind).toBe('empty');
  expect((await state(a)).status).toMatchObject({ link: 'connected' });
  await host.keyboard.press('Escape');
  await host.click('#leave');
  await expect(a.locator('#message-title')).toHaveText('The host left');
  expect(bad).toEqual([]);
});
