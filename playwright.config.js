import { defineConfig } from '@playwright/test';
import { PORT } from './e2e/settings.js';

const baseURL = `http://localhost:${PORT}`;

// End-to-end tests (docs/testing.md §8): npm run test:e2e
export default defineConfig({
  testDir: 'e2e',
  // One after another: they buy seats in the same database.
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  use: {
    baseURL,
    // The Chrome of this computer, without a window and with an empty profile of its own.
    channel: 'chrome',
    locale: 'en-GB',
    timezoneId: 'Europe/Bucharest',
    // Every step of a failed test: npx playwright show-trace test-results/…/trace.zip
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
    { name: 'phone', use: { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } },
  ],
  webServer: {
    command: 'node --env-file-if-exists=.env e2e/server.js',
    url: `${baseURL}/api/v1/health`,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
});
