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
  retries: 0,
  timeout: 90_000,
  expect: {
    timeout: 15_000
  },
  reporter: [['list']],
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  outputDir: path.join(os.tmpdir(), 'clothmarket-e2e-results'),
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
