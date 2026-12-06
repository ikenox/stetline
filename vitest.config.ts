import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Each package is a project; a package needs its own vitest.config.ts only when its
    // environment differs (e.g. the browser for web).
    projects: ['packages/*', 'scripts'],
    passWithNoTests: true,
    coverage: {
      provider: 'v8',
      reporter: ['text'],
      include: ['packages/*/src/**'],
      exclude: ['**/*.test.ts', '**/*.local.test.ts'],
    },
  },
});
