import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  globalSetup: './server.mjs',
  fullyParallel: true,
  workers: 2,
  timeout: 20_000,
  expect: { timeout: 8_000 },
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: {
    actionTimeout: 8_000,
    // The installed Chrome, so nothing is downloaded. Set E2E_CHANNEL=chromium
    // to use Playwright's own build instead.
    channel: process.env.E2E_CHANNEL || 'chrome',
    // Requests made by a service worker bypass route interception.
    serviceWorkers: 'block',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
});
