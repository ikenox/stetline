import { defineConfig } from 'vitest/config';

export const sharedConfig = defineConfig({
  test: { include: ['**/*.test.ts'], passWithNoTests: true, hookTimeout: 5000, testTimeout: 5000 },
});
