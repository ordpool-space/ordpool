import { defineConfig, devices } from '@playwright/test';
import { LOOPBACK_HOSTS, netLogArgs, offlineLaunchArgs } from 'ordpool-sdk/e2e';

/**
 * Playwright config for ordpool E2E.
 *
 * - Specs are split per project by directory:
 *     e2e/bitmap/desktop  -> only the chromium project runs these
 *     e2e/bitmap/mobile   -> only the mobile (Pixel 7) project
 *     e2e/form            -> only the form project (the spend forms' alignment)
 *     e2e/tooltip         -> only the tooltip project (the hover tooltip on its bench)
 *     e2e/paging          -> only the paging project (address history paging)
 *   Files dropped in subfolders are picked up automatically.
 * - Port 4242, not 4200: ordpool's normal dev server and other Angular
 *   dev sessions on this machine collide on 4200. Playwright owns a
 *   dedicated port so the two stacks can run side by side.
 * - webServer: auto-spawns `npm run start:ordpool-e2e` so the dev server is
 *   running before tests fire. The script runs `ng serve -c ordpool-e2e
 *   --port 4242`, a serve config with no proxy: no request can leave
 *   localhost. The bitmap-3d E2E route needs no backend, its sizes come from
 *   a Playwright-injected fixture (e2e/bitmap/fixtures/bitmap-800000.json).
 * - reuseExistingServer: lets `npm run start:ordpool-e2e` already running
 *   in another terminal serve the tests, skipping the ~30s cold-start wait.
 * - The browser reaches loopback only (`offlineLaunchArgs` from ordpool-sdk):
 *   every other host fails inside the browser. With ORDPOOL_E2E_NET_LOG_DIR
 *   set, each launch writes Chrome's net log there, and
 *   `node node_modules/ordpool-sdk/scripts/check-net-log.mjs <dir>` fails on
 *   anything that left the machine.
 *
 * First-run setup: `npm run ordpool-e2e:install` (vendored browsers are
 * ~150MB and skipped by `npm install`).
 */

// Headless Chromium throttles setInterval and rAF to ~1Hz when there's
// no compositor — empirically that eats every wait the bitmap renderer's
// physics-grounded transitions need (waitForFunction itself polls via
// setInterval inside the page). These flags keep the rendering pipeline
// running at full rate.
/**
 * One literal for the readiness probe and for what the specs navigate to,
 * matching the address `start:ordpool-e2e` is pinned to with `--host`.
 *
 * `localhost` is not usable here: it resolves to ::1 first on macOS and to
 * 127.0.0.1 first on most Linux, while `ng serve` binds a single address.
 * Probing one name that resolves differently than the server bound is how
 * the readiness check ends up talking to nobody -- the run then dies on
 * webServer.timeout with no hint as to why. Pinning both ends to the same
 * literal removes the question.
 */
const E2E_ORIGIN = 'http://127.0.0.1:4242';

const KEEP_ALIVE_FLAGS = [
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-features=IntensiveWakeUpThrottling,CalculateNativeWinOcclusion',
];

/** The launch switches of one project: render at full rate, offline, net log named for the project. */
const launchArgs = (project: string): string[] => [
  ...KEEP_ALIVE_FLAGS,
  ...offlineLaunchArgs(LOOPBACK_HOSTS),
  ...netLogArgs(`bitmap-${project}`),
];

/**
 * The per-wait bound (TESTING.md): every assertion, action, navigation and
 * in-page wait (`waitForFunction`, `waitForState`). A state that needs longer
 * is a defect in the renderer or the harness, fixed there.
 */
const WAIT_TIMEOUT_MS = 30_000;

export default defineConfig({
  testMatch: '**/*.e2e.spec.ts',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // Zero retries: a retry hides a failure behind a second roll of the dice.
  retries: 0,
  workers: 1,
  // Two reporters: a console one (GitHub annotations in CI, list-style
  // locally) plus HTML always. The HTML directory (`playwright-report/`)
  // gets uploaded as a workflow artifact in CI; locally, `npx playwright
  // show-report` opens it. `open: 'never'` keeps it from auto-launching
  // a browser on a green run.
  reporter: [
    [process.env.CI ? 'github' : 'list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    // The passing count for e2e/bitmap/check-count-floor.sh. Written only
    // when asked for, so a local run leaves no file behind.
    ...(process.env.ORDPOOL_E2E_RESULTS_JSON
      ? [['json', { outputFile: process.env.ORDPOOL_E2E_RESULTS_JSON }] as const]
      : []),
  ],
  // Each test pays a one-time setup tax in headless: full Angular boot,
  // three.js dynamic import, octree build for 3721 cubes, intro tween
  // (~3.3s). 30-40s of that sits inside beforeEach before the test body
  // even runs. 180s gives the body its own breathing room.
  timeout: 180_000,
  expect: {
    timeout: WAIT_TIMEOUT_MS,
  },
  use: {
    baseURL: E2E_ORIGIN,
    actionTimeout: WAIT_TIMEOUT_MS,
    navigationTimeout: WAIT_TIMEOUT_MS,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      testDir: './e2e/bitmap/desktop',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: launchArgs('desktop') },
      },
    },
    {
      // The spend forms' alignment (HQ FORM-CONCEPT.md): /cat21-mint and
      // /inscribe at 1280, 390 and 320, each test sets its own viewport.
      name: 'form',
      testDir: './e2e/form',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: launchArgs('form') },
      },
    },
    {
      // The block graph's hover tooltip on /dev/tooltip-bench at phone,
      // tablet and desktop size, each test sets its own viewport.
      name: 'tooltip',
      testDir: './e2e/tooltip',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: launchArgs('tooltip') },
      },
    },
    {
      // Keyset paging of the address history against a stubbed server
      // (e2e/paging/paging-harness.ts); each test sets its own viewport.
      name: 'paging',
      testDir: './e2e/paging',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: launchArgs('paging') },
      },
    },
    {
      // The mempool cube field on a generated set of transactions
      // (/e2e/mempool-3d); each test sets its own viewport.
      name: 'mempool',
      testDir: './e2e/mempool',
      testIgnore: '**/mobile/**',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: launchArgs('mempool') },
      },
    },
    // The cube field's benchmark (e2e/bench): only with BENCH set
    // (`npm run ordpool-bench`), never with the suite.
    ...(process.env['BENCH'] ? [{
      name: 'bench',
      testDir: './e2e/bench',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: launchArgs('bench') },
      },
    }] : []),
    {
      // The block's cube field on a phone: walking with the sticks and the
      // jump button, as a reader without a keyboard must be able to.
      name: 'mempool-mobile',
      testDir: './e2e/mempool/mobile',
      use: {
        ...devices['Pixel 7'],
        launchOptions: { args: launchArgs('mempool-mobile') },
      },
    },
    {
      // The "Block order" help link ("?") on the mempool-block layout at phone
      // width: the fee distribution graph above it must not overflow onto it
      // and swallow the tap (e2e/block-layout-tap mount).
      name: 'block-layout',
      testDir: './e2e/block-layout',
      use: {
        ...devices['Pixel 7'],
        launchOptions: { args: launchArgs('block-layout') },
      },
    },
    {
      name: 'mobile',
      testDir: './e2e/bitmap/mobile',
      // Pixel 7: hasTouch=true, isMobile=true, 412×915 viewport, dpr=2.625.
      // Matches the "(pointer: coarse) OR maxTouchPoints>0" branch the
      // renderer uses to switch into mobile-perf + touch-controls mode.
      use: {
        ...devices['Pixel 7'],
        launchOptions: { args: launchArgs('mobile') },
      },
    },
  ],
  webServer: {
    command: 'npm run start:ordpool-e2e',
    url: E2E_ORIGIN,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
