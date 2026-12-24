import { defineConfig } from 'vite';
// @ts-expect-error plain JavaScript tool without type declarations
import { devBridge } from './tools/node/dev-bridge.mjs';

/** GitHub Pages serves the site from /<repository>/. The deploy workflow passes the real name in BASE_PATH. */
export default defineConfig({
  base: process.env['BASE_PATH'] ?? '/vibed-xmas-shooter/',
  plugins: [devBridge()],
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
