import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Each package is a project (but the Claude Code plugins, whose tests `claude plugin test` runs); a package needs its own vitest.config.ts only when its
    // environment differs (e.g. the browser for web).
    projects: ['packages/*', '!packages/claude-plugin', '!packages/claude-plugin-dev', 'scripts'],
    passWithNoTests: true,
    globalSetup: ['./scripts/vitest-global-setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text'],
      include: ['packages/*/src/**'],
      exclude: ['**/*.test.ts', '**/*.local.test.ts', '**/*.fixture.ts'],
    },
  },
});
