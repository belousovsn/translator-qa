/// <reference types="node" />
// Loads variables from `.env` into process.env (TEST_BASE_URL, TEST_EMAIL, etc.).
import 'dotenv/config';
import { defineConfig, devices } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const authStoragePath = path.join(__dirname, 'playwright/.auth/user.json');

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: './tests',
  /* The translation specs drive several full page loads each and land around 25s
     against the deployed test environment, so Playwright's 30s default left no
     headroom: any jitter on the runner turned a passing spec into a red suite,
     with a different victim each run. The app itself answers in milliseconds —
     this is test length, not product latency. */
  timeout: 60_000,
  /* Run tests in files in parallel */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 1,
  /* Opt out of parallel tests on CI. */
  workers: process.env.CI ? 1 : undefined,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: 'html',
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('')`. */
    baseURL: process.env.TEST_BASE_URL ?? 'http://localhost:3000/',

    /* Visual artifacts: a scrubbable trace (DOM snapshots per step), a final
     * screenshot, and a video recording for every test. These power the rich,
     * embedded report in the portfolio's "Live QA Lab". Tune down (e.g.
     * 'retain-on-failure') if storage / run time becomes a concern. */
    trace: 'on',
    screenshot: 'on',
    video: 'on',
  },

  /* Configure projects for major browsers */
  projects: [
    //setup projects
    {
      name: 'auth-setup',
      testMatch: '**/auth.setup.ts'
    },
    //teardown projects,
    {
      name: 'cards-auth-cleanup',
      testMatch: '**/cardsCleanup.setup.ts'
    },
    //auth tests
    {
      name: 'auth-tests',
      testDir: './tests/auth',
      dependencies: ['auth-setup'],
      teardown: 'cards-auth-cleanup',
      use: {
        ...devices['Desktop Chrome'],
        storageState: authStoragePath,
      }
    },
    {
      name: 'chromium',
      testDir: './tests',
      testIgnore: ['**/auth/**', '**/invariants/**'],
      use: { ...devices['Desktop Chrome'] },
    },
    // Rules that hold on every screen, for all languages and games. Its own project:
    // it takes about 20 minutes and creates disposable accounts.
    {
      name: 'invariants',
      testDir: './tests/invariants',
      retries: 0,
      use: { ...devices['Desktop Chrome'], trace: 'off', video: 'off', screenshot: 'off' },
    },
    /*
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },

    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },*/

    /* Test against mobile viewports. */
    // {
    //   name: 'Mobile Chrome',
    //   use: { ...devices['Pixel 5'] },
    // },
    // {
    //   name: 'Mobile Safari',
    //   use: { ...devices['iPhone 12'] },
    // },

    /* Test against branded browsers. */
    // {
    //   name: 'Microsoft Edge',
    //   use: { ...devices['Desktop Edge'], channel: 'msedge' },
    // },
    // {
    //   name: 'Google Chrome',
    //   use: { ...devices['Desktop Chrome'], channel: 'chrome' },
    // },
  ],

  /* Run your local dev server before starting the tests */
  // webServer: {
  //   command: 'npm run start',
  //   url: 'http://localhost:3000',
  //   reuseExistingServer: !process.env.CI,
  // },
});
