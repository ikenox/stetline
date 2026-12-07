import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';

export default defineConfig({
  plugins: [solid()],
  // The page is served under a per-launch token (/<token>/), so assets are referenced relatively.
  base: './',
  build: { outDir: 'dist', emptyOutDir: true },
});
