import { defineConfig } from '@playwright/test';

/** The packaged app (M6): `npm run e2e:packaged` packs release/win-unpacked first, then runs these. */
export default defineConfig({
  testDir: 'e2e-packaged',
  outputDir: 'test-results/playwright-packaged',
  workers: 1,
  timeout: 120_000,
  reporter: 'list',
});
