import type { Plugin } from 'vite';
import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

const RELOAD_MARKER = 'kaiko-live-reload';

/**
 * While building with `--watch` (`pnpm dev:web`), the page reloads itself once a new build is
 * written: it polls its own index.html, which names the content-hashed assets, and reloads when
 * that changes. A page that is not such a build (the placeholder while the output is being
 * rewritten) is waited out. Builds without `--watch` are left as they are.
 */
const liveReload = (): Plugin => {
  let watching = false;
  return {
    name: 'kaiko-live-reload',
    configResolved: (config) => {
      watching = config.build.watch !== null;
    },
    transformIndexHtml: () =>
      watching
        ? [
            {
              tag: 'script',
              attrs: { id: RELOAD_MARKER },
              children: `(() => {
  let shown;
  const read = () => fetch(location.href, { cache: 'no-store' }).then((r) => r.text());
  setInterval(async () => {
    try {
      const text = await read();
      if (!text.includes('${RELOAD_MARKER}')) return;
      if (shown === undefined) shown = text;
      else if (text !== shown) location.reload();
    } catch {}
  }, 1000);
})();`,
              injectTo: 'head',
            },
          ]
        : [],
  };
};

export default defineConfig(({ mode }) => ({
  // The tests run the app server in Node; the Solid plugin would make dependencies resolve to
  // their browser builds.
  plugins: mode === 'test' ? [] : [solid(), liveReload()],
  // The page is served under a per-launch token (/<token>/), so assets are referenced relatively.
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // The largest chunks are grammars for syntax highlighting, each loaded only for its language.
    chunkSizeWarningLimit: 1024,
  },
  test: { environment: 'node' },
}));
