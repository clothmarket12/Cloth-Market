import type { FullConfig } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEphemeralDatabase, dropEphemeralDatabase } from './harness/db.ts';
import { allocateDistinctPorts, buildCorsOrigins } from './harness/ports.ts';
import {
  startApiServer,
  startWebServers,
  type RunningApiServer,
  type RunningWebServers
} from './harness/servers.ts';

export interface E2eRuntimeState {
  dbName: string;
  appUrl: string;
  superUrl: string;
  apiPort: number;
  apiUrl: string;
  apiPid?: number;
  storePort?: number;
  storeUrl?: string;
  storePid?: number;
  dashPort?: number;
  dashUrl?: string;
  dashPid?: number;
  adminPort?: number;
  adminUrl?: string;
  adminPid?: number;
}

interface GlobalHandles {
  api?: RunningApiServer;
  web?: RunningWebServers;
  dbName?: string;
  stateFile?: string;
}

const GLOBAL_HANDLES_KEY = '__clothmarketE2eHandles';

function getGlobalStore(): GlobalHandles {
  const g = globalThis as unknown as Record<string, GlobalHandles | undefined>;
  if (!g[GLOBAL_HANDLES_KEY]) {
    g[GLOBAL_HANDLES_KEY] = {};
  }
  return g[GLOBAL_HANDLES_KEY]!;
}

const OPTIONS_WITH_VALUE = new Set([
  '--project',
  '--config',
  '-c',
  '--reporter',
  '--grep',
  '-g',
  '--grep-invert',
  '--output',
  '--workers',
  '-j',
  '--retries',
  '--timeout',
  '--global-timeout',
  '--max-failures',
  '--shard',
  '--repeat-each',
  '--tsconfig',
  '--trace'
]);

// qa-06: tier2 (web-dashboard) and tier3 (web-admin) are browser suites now,
// so they need the web servers exactly like tier4 does.
const WEB_TIER_PROJECTS = new Set(['tier2', 'tier3', 'tier4']);

export function shouldStartWebServers(
  config: { projects: ReadonlyArray<{ name: string }> },
  argv: string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env.E2E_WITH_WEB === '1') return true;
  if (env.E2E_WITH_WEB === '0') return false;

  const testSubcommandIdx = argv.findIndex((arg, idx) => idx >= 1 && arg === 'test');
  const cliArgs = testSubcommandIdx >= 0 ? argv.slice(testSubcommandIdx + 1) : argv.slice(2);

  const projectValues: string[] = [];
  const positionalFilters: string[] = [];

  for (let i = 0; i < cliArgs.length; i += 1) {
    const arg = cliArgs[i];
    if (arg === '--') {
      positionalFilters.push(...cliArgs.slice(i + 1));
      break;
    }
    if (arg.startsWith('--project=')) {
      projectValues.push(arg.slice('--project='.length));
      continue;
    }
    if (arg === '--project') {
      const next = cliArgs[i + 1];
      if (next !== undefined) {
        projectValues.push(next);
        i += 1;
      }
      continue;
    }
    if (arg.startsWith('-')) {
      if (!arg.includes('=') && OPTIONS_WITH_VALUE.has(arg) && i + 1 < cliArgs.length) {
        i += 1;
      }
      continue;
    }
    positionalFilters.push(arg);
  }

  if (projectValues.length > 0) {
    return projectValues.some((val) =>
      val.split(',').some((p) => WEB_TIER_PROJECTS.has(p.trim().toLowerCase()))
    );
  }

  if (positionalFilters.length > 0) {
    return positionalFilters.some(
      (filter) => /\b(?:tier2|tier3|tier4)\b/i.test(filter) || /(?:^|[\\/])t[234]-/i.test(filter)
    );
  }

  // Bare `playwright test` runs all configured projects including the browser tiers
  return config.projects.some((p) => WEB_TIER_PROJECTS.has(p.name));
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  if (process.env.E2E_SKIP_SERVERS === '1') {
    return;
  }

  const withWeb = shouldStartWebServers(config);
  const stateFile =
    process.env.E2E_STATE_FILE ||
    path.join(os.tmpdir(), `clothmarket-e2e-${Date.now()}-${randomBytes(4).toString('hex')}.json`);

  process.env.E2E_STATE_FILE = stateFile;

  const handles = getGlobalStore();
  handles.stateFile = stateFile;

  const db = await createEphemeralDatabase('clothmarket_e2e');
  handles.dbName = db.dbName;

  try {
    const ports = withWeb ? await allocateDistinctPorts(4) : await allocateDistinctPorts(1);
    const apiPort = ports[0];
    const storePort = withWeb ? ports[1] : undefined;
    const dashPort = withWeb ? ports[2] : undefined;
    const adminPort = withWeb ? ports[3] : undefined;

    const corsOrigins =
      storePort && dashPort && adminPort
        ? buildCorsOrigins([storePort, dashPort, adminPort])
        : buildCorsOrigins([3001, 3002, 3003]);

    const api = await startApiServer({
      port: apiPort,
      databaseUrl: db.appUrl,
      pgSuperUrl: db.superUrl,
      corsOrigins,
      nodeEnv: 'development',
      devAuthEnabled: true,
      // PERF-003 (4.3): tier2's report-cap test asserts 400 REPORT_TOO_LARGE
      // with six seeded orders; no other browser-tier spec exports reports.
      extraEnv: { REPORT_MAX_EXPORT_ROWS: '5' }
    });
    handles.api = api;

    let web: RunningWebServers | undefined;
    if (withWeb && storePort && dashPort && adminPort) {
      web = await startWebServers({
        apiUrl: api.apiUrl,
        storePort,
        dashPort,
        adminPort
      });
      handles.web = web;
    }

    const state: E2eRuntimeState = {
      dbName: db.dbName,
      appUrl: db.appUrl,
      superUrl: db.superUrl,
      apiPort: api.port,
      apiUrl: api.apiUrl,
      apiPid: api.child.pid,
      storePort: web?.store.port,
      storeUrl: web?.store.url,
      storePid: web?.store.child.pid,
      dashPort: web?.dash.port,
      dashUrl: web?.dash.url,
      dashPid: web?.dash.child.pid,
      adminPort: web?.admin.port,
      adminUrl: web?.admin.url,
      adminPid: web?.admin.child.pid
    };

    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });

    process.env.E2E_DB_NAME = state.dbName;
    process.env.E2E_APP_URL = state.appUrl;
    process.env.E2E_SUPER_URL = state.superUrl;
    process.env.E2E_API_URL = state.apiUrl;
    if (state.storeUrl) process.env.E2E_STORE_URL = state.storeUrl;
    if (state.dashUrl) process.env.E2E_DASH_URL = state.dashUrl;
    if (state.adminUrl) process.env.E2E_ADMIN_URL = state.adminUrl;
  } catch (err) {
    if (handles.web) await handles.web.stopAll().catch(() => {});
    if (handles.api) await handles.api.stop().catch(() => {});
    await dropEphemeralDatabase(db.dbName).catch(() => {});
    throw err;
  }
}
