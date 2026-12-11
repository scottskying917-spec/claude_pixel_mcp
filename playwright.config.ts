import { defineConfig } from '@playwright/test';

// Every app a test launches is isolated, and with this it takes the keys a test sends while a terminal or another
// program is in front (12/10 優化第 3 點): no more keys lost to a stolen focus, so two files can run side by side.
process.env.PIXEL_OFFICE_ASSUME_FOCUS = '1';

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results/playwright',
  workers: 2,
  timeout: 90_000,
  // A Stop's call now waits STOP_GRACE_MS (3 s, 12/11) before it comes: 5 s left too little room beside it.
  expect: { timeout: 10_000 },
  reporter: 'list',
});
