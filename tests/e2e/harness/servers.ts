import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { E2E_TEST_JWT_SECRET, getRepoRoot, redactUrlCredentials } from './db.ts';
import { allocateDistinctPorts, allocateFreePort, buildCorsOrigins, buildLocalUrl } from './ports.ts';

export interface ApiServerOptions {
  port?: number;
  databaseUrl?: string;
  pgSuperUrl?: string;
  corsOrigins?: string;
  nodeEnv?: string;
  jwtSecret?: string;
  devAuthEnabled?: boolean | string;
  allowDegraded?: boolean;
  extraEnv?: Record<string, string | undefined>;
  timeoutMs?: number;
}

export interface RunningServer {
  port: number;
  url: string;
  child: ChildProcess;
  getLogs: () => { stdout: string; stderr: string };
  stop: () => Promise<void>;
}

export interface RunningApiServer extends RunningServer {
  apiUrl: string;
}

export interface WebServersOptions {
  apiUrl: string;
  storePort?: number;
  dashPort?: number;
  adminPort?: number;
  timeoutMs?: number;
}

export interface StorefrontProdOptions {
  apiUrl: string;
  port?: number;
  timeoutMs?: number;
}

export interface ConsoleProdOptions {
  /** Workspace app directory name, e.g. 'web-dashboard' or 'web-admin'. */
  appDirName: 'web-dashboard' | 'web-admin';
  port?: number;
  timeoutMs?: number;
}

export interface RunningWebServers {
  store: RunningServer;
  dash: RunningServer;
  admin: RunningServer;
  stopAll: () => Promise<void>;
}

function sanitizeLogs(text: string): string {
  return text.replace(/postgres(ql)?:\/\/[^\s'"]+/gi, '<redacted-db-url>');
}

function attachLogRing(child: ChildProcess, maxChars = 16000): () => { stdout: string; stderr: string } {
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8');
    if (stdout.length > maxChars) stdout = stdout.slice(-maxChars);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
    if (stderr.length > maxChars) stderr = stderr.slice(-maxChars);
  });
  return () => ({ stdout: sanitizeLogs(stdout), stderr: sanitizeLogs(stderr) });
}

/**
 * Cleanly terminates ONLY the spawned child process tree without touching any
 * unrelated system or developer processes (R4).
 */
export async function stopProcessTree(child: ChildProcess | null | undefined): Promise<void> {
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  const pid = child.pid;
  const exitPromise = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => resolve(), 5000);
    timer.unref();
    child.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });

  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => {
        resolve();
      });
    });
    await exitPromise;
    return;
  }

  try {
    child.kill('SIGTERM');
  } catch {
    return;
  }

  const exitedGracefully = await Promise.race([
    exitPromise.then(() => true),
    new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), 3000);
      t.unref();
    })
  ]);

  if (!exitedGracefully && child.exitCode === null) {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore if already exited
    }
    await exitPromise;
  }
}

async function waitForHttpReady(
  url: string,
  child: ChildProcess,
  getLogs: () => { stdout: string; stderr: string },
  acceptStatus: (status: number) => boolean,
  timeoutMs: number,
  label: string
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'not polled yet';

  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      const logs = getLogs();
      throw new Error(
        `${label} exited prematurely (code=${child.exitCode}, signal=${child.signalCode}).\nStdout:\n${logs.stdout}\nStderr:\n${logs.stderr}`
      );
    }

    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(2000)
      });
      await res.text().catch(() => '');
      if (acceptStatus(res.status)) {
        return;
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }

    await new Promise((r) => setTimeout(r, 250));
  }

  const logs = getLogs();
  throw new Error(
    `Timed out waiting for ${label} at ${url} after ${timeoutMs}ms (lastError=${lastError}).\nStdout:\n${logs.stdout}\nStderr:\n${logs.stderr}`
  );
}

export const DEFAULT_API_TIMEOUT_MS = 60_000;
export const DEFAULT_WEB_TIMEOUT_MS = 90_000;

export function normalizeLoopbackUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === 'localhost') {
      parsed.hostname = '127.0.0.1';
    }
    const result = parsed.toString();
    return rawUrl.endsWith('/') ? result : result.replace(/\/+$/, '');
  } catch {
    return rawUrl;
  }
}

export function buildApiServerUrls(port: number): { url: string; apiUrl: string; healthUrl: string } {
  const url = buildLocalUrl(port, '', '127.0.0.1');
  return {
    url,
    apiUrl: `${url}/api/v1`,
    healthUrl: `${url}/api/v1/health`
  };
}

export function buildApiChildEnv(
  port: number,
  opts: ApiServerOptions = {},
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const nodeEnv = opts.nodeEnv ?? 'development';
  const childEnv: NodeJS.ProcessEnv = {
    ...baseEnv,
    PORT: String(port),
    NODE_ENV: nodeEnv,
    JWT_SECRET: opts.jwtSecret ?? E2E_TEST_JWT_SECRET,
    DEV_AUTH_ENABLED:
      opts.devAuthEnabled === undefined
        ? nodeEnv === 'production'
          ? 'false'
          : 'true'
        : String(opts.devAuthEnabled),
    CORS_ORIGINS: opts.corsOrigins ?? buildCorsOrigins([3001, 3002, 3003])
  };

  if (opts.databaseUrl === '') {
    childEnv.DATABASE_URL = '';
  } else if (opts.databaseUrl !== undefined) {
    childEnv.DATABASE_URL = opts.databaseUrl;
  }

  if (opts.pgSuperUrl === '') {
    childEnv.PG_SUPER_URL = '';
  } else if (opts.pgSuperUrl !== undefined) {
    childEnv.PG_SUPER_URL = opts.pgSuperUrl;
  }

  if (opts.extraEnv) {
    for (const [k, v] of Object.entries(opts.extraEnv)) {
      if (v === undefined) {
        delete childEnv[k];
      } else {
        childEnv[k] = v;
      }
    }
  }

  return childEnv;
}

/**
 * Spawns `node apps/api/dist/main.js` on a dynamically allocated free port (R4).
 */
export async function startApiServer(opts: ApiServerOptions = {}): Promise<RunningApiServer> {
  const repoRoot = getRepoRoot();
  const apiDir = path.join(repoRoot, 'apps', 'api');
  const mainJs = path.join(apiDir, 'dist', 'main.js');

  if (!fs.existsSync(mainJs)) {
    throw new Error(
      `API build artifact not found at ${mainJs}. Run "pnpm --filter @clothmarket/api build" first.`
    );
  }

  const port = opts.port ?? (await allocateFreePort());
  const childEnv = buildApiChildEnv(port, opts);

  const child = spawn(process.execPath, [mainJs], {
    cwd: apiDir,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const getLogs = attachLogRing(child);
  const { url, apiUrl, healthUrl } = buildApiServerUrls(port);

  try {
    await waitForHttpReady(
      healthUrl,
      child,
      getLogs,
      (status) => status === 200 || (Boolean(opts.allowDegraded) && status === 503),
      opts.timeoutMs ?? DEFAULT_API_TIMEOUT_MS,
      `apps/api (${opts.databaseUrl ? redactUrlCredentials(opts.databaseUrl) : 'no-db'})`
    );
  } catch (err) {
    await stopProcessTree(child);
    throw err;
  }

  return {
    port,
    url,
    apiUrl,
    child,
    getLogs,
    stop: () => stopProcessTree(child)
  };
}

function spawnNextDev(appDir: string, port: number, env: NodeJS.ProcessEnv): ChildProcess {
  const nextBin = path.join(appDir, 'node_modules', 'next', 'dist', 'bin', 'next');
  if (fs.existsSync(nextBin)) {
    return spawn(process.execPath, [nextBin, 'dev', '-p', String(port), '-H', '127.0.0.1'], {
      cwd: appDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  }
  return spawn('pnpm', ['exec', 'next', 'dev', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: appDir,
    env,
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

// qa-14 (6.15): production-mode twin of spawnNextDev — `next start` serves
// the existing .next build (ISR/SSR contract, no compile step).
function spawnNextProd(appDir: string, port: number, env: NodeJS.ProcessEnv): ChildProcess {
  const nextBin = path.join(appDir, 'node_modules', 'next', 'dist', 'bin', 'next');
  if (fs.existsSync(nextBin)) {
    return spawn(process.execPath, [nextBin, 'start', '-p', String(port), '-H', '127.0.0.1'], {
      cwd: appDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  }
  return spawn('pnpm', ['exec', 'next', 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: appDir,
    env,
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

function spawnViteDev(appDir: string, port: number, env: NodeJS.ProcessEnv): ChildProcess {
  const viteBin = path.join(appDir, 'node_modules', 'vite', 'bin', 'vite.js');
  if (fs.existsSync(viteBin)) {
    return spawn(process.execPath, [viteBin, '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
      cwd: appDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  }
  return spawn('pnpm', ['exec', 'vite', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: appDir,
    env,
    shell: process.platform === 'win32',
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

// SYS2-TST-004: production-mode twin of spawnViteDev — `vite preview` serves
// the built dist/ exactly as a static deploy would (minified assets, built
// index.html incl. the injected production CSP meta, no on-demand compile).
function spawnVitePreview(appDir: string, port: number, env: NodeJS.ProcessEnv): ChildProcess {
  const viteBin = path.join(appDir, 'node_modules', 'vite', 'bin', 'vite.js');
  if (fs.existsSync(viteBin)) {
    return spawn(
      process.execPath,
      [viteBin, 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
      {
        cwd: appDir,
        env,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );
  }
  return spawn(
    'pnpm',
    ['exec', 'vite', 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
    {
      cwd: appDir,
      env,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
}

export function buildWebServerUrlsAndEnv(
  opts: {
    apiUrl: string;
    storePort: number;
    dashPort: number;
    adminPort: number;
  },
  baseEnv: NodeJS.ProcessEnv = process.env
): {
  apiUrl: string;
  storeUrl: string;
  dashUrl: string;
  adminUrl: string;
  storeEnv: NodeJS.ProcessEnv;
  dashEnv: NodeJS.ProcessEnv;
  adminEnv: NodeJS.ProcessEnv;
} {
  const apiUrl = normalizeLoopbackUrl(opts.apiUrl);
  // The storefront (Next) runs on 'localhost', not '127.0.0.1': Next dev
  // normalizes 127.0.0.1 -> localhost when rewriting non-locale URLs
  // (proxy.ts), so a 127.0.0.1-based storeUrl makes the browser Origin
  // (127.0.0.1) mismatch the rewritten Host (localhost) and the BFF's
  // sameOrigin CSRF check 403s mutating BFF routes (/account/disputes).
  // Serving on localhost keeps Origin and Host aligned end to end.
  const storeUrl = buildLocalUrl(opts.storePort, '', 'localhost');
  const dashUrl = buildLocalUrl(opts.dashPort, '', '127.0.0.1');
  const adminUrl = buildLocalUrl(opts.adminPort, '', '127.0.0.1');

  return {
    apiUrl,
    storeUrl,
    dashUrl,
    adminUrl,
    storeEnv: {
      ...baseEnv,
      PORT: String(opts.storePort),
      NEXT_PUBLIC_API_BASE: apiUrl,
      NEXT_PUBLIC_API_URL: apiUrl,
      NEXT_PUBLIC_SITE_URL: storeUrl
    },
    dashEnv: {
      ...baseEnv,
      VITE_API_URL: apiUrl
    },
    adminEnv: {
      ...baseEnv,
      VITE_API_URL: apiUrl,
      VITE_DASHBOARD_URL: dashUrl
    }
  };
}

/**
 * Starts web-storefront (Next dev), web-dashboard (Vite), and web-admin (Vite)
 * on dynamically allocated free ports wired to `apiUrl` (R4).
 */
export async function startWebServers(opts: WebServersOptions): Promise<RunningWebServers> {
  const repoRoot = getRepoRoot();
  const needed = [opts.storePort, opts.dashPort, opts.adminPort].filter((p) => p === undefined).length;
  const allocated = needed > 0 ? await allocateDistinctPorts(needed) : [];
  let idx = 0;

  const storePort = opts.storePort ?? allocated[idx++];
  const dashPort = opts.dashPort ?? allocated[idx++];
  const adminPort = opts.adminPort ?? allocated[idx++];
  const timeoutMs = opts.timeoutMs ?? DEFAULT_WEB_TIMEOUT_MS;

  const storeDir = path.join(repoRoot, 'apps', 'web-storefront');
  const dashDir = path.join(repoRoot, 'apps', 'web-dashboard');
  const adminDir = path.join(repoRoot, 'apps', 'web-admin');

  const { storeUrl, dashUrl, adminUrl, storeEnv, dashEnv, adminEnv } = buildWebServerUrlsAndEnv({
    apiUrl: opts.apiUrl,
    storePort,
    dashPort,
    adminPort
  });

  const storeChild = spawnNextDev(storeDir, storePort, storeEnv);
  const dashChild = spawnViteDev(dashDir, dashPort, dashEnv);
  const adminChild = spawnViteDev(adminDir, adminPort, adminEnv);

  const storeLogs = attachLogRing(storeChild);
  const dashLogs = attachLogRing(dashChild);
  const adminLogs = attachLogRing(adminChild);

  const stopAll = async (): Promise<void> => {
    await Promise.all([
      stopProcessTree(storeChild),
      stopProcessTree(dashChild),
      stopProcessTree(adminChild)
    ]);
  };

  try {
    await Promise.all([
      waitForHttpReady(
        `${storeUrl}/`,
        storeChild,
        storeLogs,
        (s) => s >= 200 && s < 500,
        timeoutMs,
        'apps/web-storefront'
      ),
      waitForHttpReady(
        `${dashUrl}/`,
        dashChild,
        dashLogs,
        (s) => s >= 200 && s < 500,
        timeoutMs,
        'apps/web-dashboard'
      ),
      waitForHttpReady(
        `${adminUrl}/`,
        adminChild,
        adminLogs,
        (s) => s >= 200 && s < 500,
        timeoutMs,
        'apps/web-admin'
      )
    ]);
  } catch (err) {
    await stopAll();
    throw err;
  }

  return {
    store: {
      port: storePort,
      url: storeUrl,
      child: storeChild,
      getLogs: storeLogs,
      stop: () => stopProcessTree(storeChild)
    },
    dash: {
      port: dashPort,
      url: dashUrl,
      child: dashChild,
      getLogs: dashLogs,
      stop: () => stopProcessTree(dashChild)
    },
    admin: {
      port: adminPort,
      url: adminUrl,
      child: adminChild,
      getLogs: adminLogs,
      stop: () => stopProcessTree(adminChild)
    },
    stopAll
  };
}

/**
 * Starts web-storefront in PRODUCTION mode (`next start`) on a dynamically
 * allocated free port wired to `apiUrl` (qa-14 / 6.15 prod smoke). The env
 * wiring mirrors buildWebServerUrlsAndEnv's storeEnv so the child sees the
 * same NEXT_PUBLIC_* contract as the dev path — but note NEXT_PUBLIC_API_BASE
 * is baked into the production build at build time, so `apiUrl` must match
 * the baked API_BASE (default http://localhost:3000/api/v1) for server-side
 * fetches to reach the API.
 */
export async function startStorefrontProd(opts: StorefrontProdOptions): Promise<RunningServer> {
  const repoRoot = getRepoRoot();
  const storeDir = path.join(repoRoot, 'apps', 'web-storefront');
  const buildIdPath = path.join(storeDir, '.next', 'BUILD_ID');

  if (!fs.existsSync(buildIdPath)) {
    throw new Error(
      `Storefront production build not found at ${path.join(storeDir, '.next')}. Run "pnpm --filter @clothmarket/web-storefront build" first.`
    );
  }

  const port = opts.port ?? (await allocateFreePort());
  const timeoutMs = opts.timeoutMs ?? DEFAULT_WEB_TIMEOUT_MS;

  const apiUrl = normalizeLoopbackUrl(opts.apiUrl);
  const storeUrl = buildLocalUrl(port, '', '127.0.0.1');
  const storeEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    NEXT_PUBLIC_API_BASE: apiUrl,
    NEXT_PUBLIC_API_URL: apiUrl,
    NEXT_PUBLIC_SITE_URL: storeUrl
  };

  const storeChild = spawnNextProd(storeDir, port, storeEnv);
  const storeLogs = attachLogRing(storeChild);

  try {
    await waitForHttpReady(
      `${storeUrl}/`,
      storeChild,
      storeLogs,
      (s) => s >= 200 && s < 500,
      timeoutMs,
      'apps/web-storefront (next start)'
    );
  } catch (err) {
    await stopProcessTree(storeChild);
    throw err;
  }

  return {
    port,
    url: storeUrl,
    child: storeChild,
    getLogs: storeLogs,
    stop: () => stopProcessTree(storeChild)
  };
}

/**
 * SYS2-TST-004: serves a built console (dashboard/admin) in PRODUCTION mode
 * with `vite preview --strictPort`. The dist/ assets are exactly what a static
 * deploy ships, so a prod-only breakage (tree-shaken module, minifier issue,
 * broken preview routing, production CSP meta) fails this smoke instead of
 * only the dev-server tier suites.
 */
export async function startConsoleProd(opts: ConsoleProdOptions): Promise<RunningServer> {
  const repoRoot = getRepoRoot();
  const appDir = path.join(repoRoot, 'apps', opts.appDirName);
  const indexHtml = path.join(appDir, 'dist', 'index.html');

  if (!fs.existsSync(indexHtml)) {
    throw new Error(
      `Production console build not found at ${path.join(appDir, 'dist')}. ` +
        `Run "pnpm --filter @clothmarket/${opts.appDirName} build" first.`
    );
  }

  const port = opts.port ?? (await allocateFreePort());
  const timeoutMs = opts.timeoutMs ?? DEFAULT_WEB_TIMEOUT_MS;
  const url = buildLocalUrl(port, '', '127.0.0.1');

  const child = spawnVitePreview(appDir, port, { ...process.env });
  const logs = attachLogRing(child);

  try {
    await waitForHttpReady(
      `${url}/`,
      child,
      logs,
      (s) => s >= 200 && s < 500,
      timeoutMs,
      `apps/${opts.appDirName} (vite preview)`
    );
  } catch (err) {
    await stopProcessTree(child);
    throw err;
  }

  return {
    port,
    url,
    child,
    getLogs: logs,
    stop: () => stopProcessTree(child)
  };
}

export function buildDefaultCorsForPorts(storePort: number, dashPort: number, adminPort: number): string {
  return buildCorsOrigins([storePort, dashPort, adminPort]);
}
