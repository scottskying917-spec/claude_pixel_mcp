import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['src/**/*.test.ts', 'scripts/**/*.test.ts', '.claude/skills/verify-pixel-office/scripts/**/*.test.ts'] },
});
