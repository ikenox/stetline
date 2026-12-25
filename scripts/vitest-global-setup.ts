// Run once by Vitest before the tests (vitest.config.ts). What it sets in process.env, every test
// sees, and every process a test starts.
import { join } from 'node:path';

export const setup = (): void => {
  // A test that serves the Web UI from its source (serve.dev, --dev) has Vite optimize dependencies
  // here, not in the directory a Stetline in use on this checkout serves them from: it would
  // replace them, and that Stetline's page would fail to load the ones it imports lazily
  // (packages/server/src/web-dev.ts).
  process.env['STETLINE_VITE_CACHE_DIR'] = join(
    import.meta.dirname,
    '../packages/web/node_modules/.vite-test',
  );
};
