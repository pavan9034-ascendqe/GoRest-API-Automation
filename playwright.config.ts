import { defineConfig } from '@playwright/test';
import { env } from './config/environments';

/** All tests run against the live GoRest v3 API: https://gorest.co.in/public/v3 */
export default defineConfig({
  testDir: './tests',
  globalSetup: './src/fixtures/global-setup.ts',
  timeout: env.testTimeoutMs,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: env.workers,
  outputDir: 'reports/test-results',
  reporter: [
    ['list'],
    ['html', { outputFolder: 'reports/html', open: 'never' }],
    ['junit', { outputFile: 'reports/junit/results.xml' }],
    ['json', { outputFile: 'reports/json/results.json' }],
  ],
  // API-only project: no browser is used, so `npx playwright install` is not needed.
  projects: [{ name: env.name }],
});
