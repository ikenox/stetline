import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Each package is a project; a package needs its own vitest.config.ts only when its
    // environment differs (e.g. the browser for web).
    projects: ['packages/*'],
    passWithNoTests: true,
    coverage: {
      provider: 'v8',
      reporter: ['text'],
      include: ['packages/*/src/**'],
      exclude: ['**/*.spec.ts', '**/*.local.spec.ts'],
    },
  },
});
