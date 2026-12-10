import { defineConfig } from '@playwright/test';

// As in playwright.config.ts: the packaged app takes the keys a test sends though another program is in front.
process.env.PIXEL_OFFICE_ASSUME_FOCUS = '1';

/** The packaged app (M6): `npm run e2e:packaged` packs release/win-unpacked first, then runs these. */
export default defineConfig({
  testDir: 'e2e-packaged',
  outputDir: 'test-results/playwright-packaged',
  workers: 1,
  timeout: 120_000,
  reporter: 'list',
});
