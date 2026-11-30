import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['**/*.test.ts'],
    exclude: ['**/node_modules/**'],
    passWithNoTests: true,
    hookTimeout: 5000,
    testTimeout: 5000,
    coverage: {
      provider: 'v8',
      reporter: ['text'],
      exclude: ['**/vitest.*.ts', '**/*.local.test.ts', '**/*.test.ts'],
    },
  },
});
