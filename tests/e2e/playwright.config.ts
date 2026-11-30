import { defineConfig, chromium } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function detectChromiumExecutable(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }

  try {
    const defaultPath = chromium.executablePath();
    if (defaultPath && fs.existsSync(defaultPath)) {
      return defaultPath;
    }
  } catch {
    // Fall through to cache scan
  }

  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright')
      : path.join(os.homedir(), '.cache', 'ms-playwright')
  ].filter((p): p is string => Boolean(p));

  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const entries = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
      .reverse();

    for (const dirName of entries) {
      const candidates =
        process.platform === 'win32'
          ? [
              path.join(root, dirName, 'chrome-win64', 'chrome.exe'),
              path.join(root, dirName, 'chrome-win', 'chrome.exe'),
              path.join(root, dirName, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')
            ]
          : [
              path.join(root, dirName, 'chrome-linux', 'chrome'),
              path.join(root, dirName, 'chrome-headless-shell-linux64', 'chrome-headless-shell')
            ];

      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
  }

  return undefined;
}

const detectedChromium = detectChromiumExecutable();

// qa-06: tier2 (dashboard) and tier3 (admin) are real browser suites now, so
// they share tier4's Chromium resolution (CI installs Playwright Chromium;
// local machines fall back to the cache scan).
const browserUse = {
  browserName: 'chromium' as const,
  headless: true,
  ...(detectedChromium ? { launchOptions: { executablePath: detectedChromium } } : {})
};

export default defineConfig({
  testDir: '.',
  fullyParallel: false,
  workers: 1,
  // SYS-TST-005: CI runs against freshly booted Vite/Next DEV servers, whose
  // first-hit on-demand compilation can exceed a 90s test timeout on a slow
  // runner. One SERIAL retry (workers stays 1, so retries never run in
  // parallel with other tests) absorbs that transient without hiding logic
  // failures: a real failure still fails both attempts. Locally, retries
  // stay 0 so flaky tests surface immediately.
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: {
    timeout: 15_000
  },
  // qa-13 (6.14): failure artifacts — traces and screenshots are retained only
  // on failure (video omitted: too expensive for full tier2-4 runs) and land
  // in a stable 'test-results' path (gitignored) for CI upload; the HTML
  // report never opens a browser; test.only is a hard error in CI.
  reporter: [['list'], ['html', { open: 'never' }]],
  forbidOnly: true,
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  outputDir: 'test-results',
  projects: [
    {
      name: 'tier1',
      testMatch: /tier1\/.*\.spec\.ts$/
    },
    {
      name: 'tier2',
      testMatch: /tier2\/.*\.spec\.ts$/,
      use: browserUse
    },
    {
      name: 'tier3',
      testMatch: /tier3\/.*\.spec\.ts$/,
      use: browserUse
    },
    {
      name: 'tier4',
      testMatch: /tier4\/.*\.spec\.ts$/,
      use: browserUse
    }
  ]
});
