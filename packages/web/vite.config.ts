import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => ({
  // The tests run the app server in Node; the Solid plugin would make dependencies resolve to
  // their browser builds.
  plugins: mode === 'test' ? [] : [solid()],
  // The page is served under a per-launch token (/<token>/), so assets are referenced relatively.
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // The largest chunks are grammars for syntax highlighting, each loaded only for its language.
    chunkSizeWarningLimit: 1024,
  },
  // The highlighting worker loads grammars lazily, which only a module worker can.
  worker: { format: 'es' },
  test: { environment: 'node' },
}));
