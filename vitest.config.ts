import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['**/*.spec.ts'],
    exclude: ['**/node_modules/**', '.claude/**'],
    passWithNoTests: true,
    hookTimeout: 5000,
    testTimeout: 5000,
    coverage: {
      provider: 'v8',
      reporter: ['text'],
      exclude: ['**/vitest.*.ts', '**/*.local.spec.ts', '**/*.spec.ts', '**/test-support/**'],
    },
  },
});
