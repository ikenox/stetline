import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [solid()],
  // The page is served under a per-launch token (/<token>/), so assets are referenced relatively.
  base: './',
  build: { outDir: 'dist', emptyOutDir: true },
  // vite-plugin-solid would pick jsdom; the requirement tests drive a real browser instead.
  test: { environment: 'node' },
});
