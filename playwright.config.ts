import { defineConfig, devices } from '@playwright/test';

const gpu = process.env['CI'] ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : process.platform === 'win32' ? ['--use-angle=d3d11', '--enable-gpu'] : [];
// Runners without a GPU draw a full-size window at under 4 fps, which is below what the game can catch up with.
const desktop = process.env['CI'] ? { viewport: { width: 640, height: 360 } } : {};
const chromium = { args: [...gpu, '--disable-features=WebRtcHideLocalIpsWithMdns'] };
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 90_000,
  fullyParallel: true,
  workers: process.env['CI'] ? 1 : 8,
  retries: process.env['CI'] ? 1 : 0,
  reporter: [['list']],
  globalSetup: './tests/e2e/peer-server.ts',
  use: { baseURL: 'http://localhost:4173/vibed-xmas-shooter/', trace: 'retain-on-failure' },
  webServer: { command: 'npx vite preview --port 4173 --strictPort', url: 'http://localhost:4173/vibed-xmas-shooter/', reuseExistingServer: !process.env['CI'] },
  projects: [
    { name: 'desktop', testMatch: /(desktop|online|errors|friends)\.spec\.ts/, use: { ...devices['Desktop Chrome'], ...desktop, launchOptions: chromium } },
    { name: 'android', testMatch: /(touch|multitouch)\.spec\.ts/, use: { ...devices['Pixel 7 landscape'], launchOptions: chromium } },
    // Playwright's WebKit composites in software: a 3x screen gives 20 fps and a 1x screen 99. Layout is tested at 3x, the full match at 1x.
    { name: 'iphone', testMatch: /touch\.spec\.ts/, testIgnore: /multitouch/, grepInvert: /completes/, use: { ...devices['iPhone 15 landscape'] } },
    { name: 'iphone-match', testMatch: /touch\.spec\.ts/, testIgnore: /multitouch/, grep: /completes/, use: { ...devices['iPhone 15 landscape'], deviceScaleFactor: 1 } },
  ],
});
