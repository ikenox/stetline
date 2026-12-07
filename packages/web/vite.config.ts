import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => ({
  // The tests run the app server in Node; the Solid plugin would make dependencies resolve to
  // their browser builds.
  plugins: mode === 'test' ? [] : [solid()],
  // The page is served under a per-launch token (/<token>/), so assets are referenced relatively.
  base: './',
  build: { outDir: 'dist', emptyOutDir: true },
  test: { environment: 'node' },
}));
