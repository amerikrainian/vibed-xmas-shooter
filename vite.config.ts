import { defineConfig } from 'vite';

/** GitHub Pages serves the site from /<repository>/. The deploy workflow passes the real name in BASE_PATH. */
export default defineConfig({
  base: process.env['BASE_PATH'] ?? '/vibed-xmas-shooter/',
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
