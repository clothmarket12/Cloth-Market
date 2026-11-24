import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { dropEphemeralDatabase } from './harness/db.ts';
import type { RunningApiServer, RunningWebServers } from './harness/servers.ts';
import type { E2eRuntimeState } from './global-setup.ts';

interface GlobalHandles {
  api?: RunningApiServer;
  web?: RunningWebServers;
  dbName?: string;
  stateFile?: string;
}

const GLOBAL_HANDLES_KEY = '__clothmarketE2eHandles';

async function killPidFallback(pid: number | undefined): Promise<void> {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => resolve());
    });
    return;
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // already exited
  }
}

export default async function globalTeardown(): Promise<void> {
  if (process.env.E2E_SKIP_SERVERS === '1') {
    return;
  }

  const g = globalThis as unknown as Record<string, GlobalHandles | undefined>;
  const handles = g[GLOBAL_HANDLES_KEY];
  const stateFile = handles?.stateFile || process.env.E2E_STATE_FILE;

  let persistedState: Partial<E2eRuntimeState> | undefined;
  if (stateFile && fs.existsSync(stateFile)) {
    try {
      persistedState = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as Partial<E2eRuntimeState>;
    } catch {
      persistedState = undefined;
    }
  }

  try {
    if (handles?.web) {
      await handles.web.stopAll();
    } else if (persistedState) {
      await Promise.all([
        killPidFallback(persistedState.storePid),
        killPidFallback(persistedState.dashPid),
        killPidFallback(persistedState.adminPid)
      ]);
    }

    if (handles?.api) {
      await handles.api.stop();
    } else if (persistedState?.apiPid) {
      await killPidFallback(persistedState.apiPid);
    }
  } finally {
    const dbName = handles?.dbName || persistedState?.dbName || process.env.E2E_DB_NAME;
    if (dbName) {
      await dropEphemeralDatabase(dbName).catch((err) => {
        console.error(`[e2e teardown] failed to drop ephemeral database ${dbName}:`, err);
      });
    }

    if (stateFile && fs.existsSync(stateFile)) {
      fs.rmSync(stateFile, { force: true });
    }
  }
}
