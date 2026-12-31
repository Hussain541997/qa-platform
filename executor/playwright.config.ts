import { defineConfig, devices } from '@playwright/test';

/**
 * Minimal Playwright config for executing QA-Platform-generated specs.
 * Specs are staged under tests/generated/<projectId>/ by the backend.
 * BASE_URL is injected per-run via environment when a project targetUrl is set.
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  retries: 0,
  workers: 2,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  reporter: [['list']],
  outputDir: 'test-results/artifacts',
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:3000',
    // Per-project artifact toggles injected by the backend via QA_* env vars.
    trace: (process.env.QA_TRACE as 'off' | 'on' | 'retain-on-failure' | undefined) ?? 'retain-on-failure',
    video: (process.env.QA_VIDEO as 'off' | 'on' | 'retain-on-failure' | undefined) ?? 'retain-on-failure',
    screenshot: (process.env.QA_SCREENSHOT as 'off' | 'on' | 'only-on-failure' | undefined) ?? 'only-on-failure',
    actionTimeout: 10_000,
    navigationTimeout: 30_000
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] }
    }
  ]
});
