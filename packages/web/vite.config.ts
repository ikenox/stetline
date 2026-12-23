import { bundledLanguages } from 'shiki/langs';
import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => ({
  // The tests run the app server in Node; the Solid plugin would make dependencies resolve to
  // their browser builds.
  plugins: mode === 'test' ? [] : [solid()],
  // The page is served under a per-launch token (/<token>/), so assets are referenced relatively.
  base: './',
  // The names alone: importing them from Shiki would build every grammar into the page's own chunks
  // too, beside the highlighting worker's, which are the ones loaded.
  define: { __HIGHLIGHTED_LANGUAGES__: JSON.stringify(Object.keys(bundledLanguages)) },
  // Vite does not look for dependencies in workers by itself: found only once highlighting starts,
  // they would reload the page.
  optimizeDeps: { entries: ['index.html', 'src/tokenize-worker.ts'] },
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
