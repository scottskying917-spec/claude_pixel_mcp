import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts', '.claude/skills/verify-pixel-office/scripts/**/*.test.ts'],
    // GitHub's runners (CI=true) are several times slower than a desk machine: a test there gets 30 s, not 5.
    testTimeout: process.env.CI === 'true' ? 30_000 : 5_000,
  },
});
