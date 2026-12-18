import { defineConfig, devices } from '@playwright/test';

/**
 * E2E tests run against a real Colony stack (installed with deploy/install.sh --build).
 * COLONY_URL: where it runs. COLONY_SETUP_CODE: the code the installer printed.
 * Run with ./dev e2e (uses the Playwright container; nothing installed on the host).
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: {
    baseURL: process.env.COLONY_URL ?? 'http://localhost:8080',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'desktop', use: { ...devices['Desktop Chrome'] } }],
});
