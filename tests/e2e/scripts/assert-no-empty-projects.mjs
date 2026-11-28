#!/usr/bin/env node
// qa-06: fails when a configured Playwright project resolves to zero tests.
// `playwright test --list` only errors when the TOTAL count is zero, so empty
// projects (a tier directory with no specs) otherwise pass silently. Each
// collected test prints one line like:
//   [tier1] › tier1\a1-api-smoke.spec.ts:24:3 › title   (backslashes on
//                                                       Windows, forward
//                                                       slashes elsewhere)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const e2eDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Review fix: derive the tier list from the on-disk tier directories (the
// playwright.config.ts projects mirror them) instead of hardcoding.
const projects = fs
  .readdirSync(e2eDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && /^tier\d+$/.test(d.name))
  .map((d) => d.name)
  .sort();

// Review fix: execFileSync('pnpm.cmd') throws EINVAL on Windows; run through
// the shell so the pnpm shim resolves via PATH on every platform.
const runOpts = {
  cwd: e2eDir,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
  ...(process.platform === 'win32' ? { shell: true } : {})
};

let out;
try {
  out = execFileSync('pnpm', ['exec', 'playwright', 'test', '--list'], runOpts);
} catch (err) {
  console.error(String(err.stdout ?? err.stderr ?? err));
  process.exit(1);
}

// The --list output renders each test as "[tierN] › tierN\spec.ts:… › …" —
// match the bracketed project tag OR a path-separator-delimited directory.
const missing = projects.filter(
  (tier) => !new RegExp(`(\\[${tier}\\])|([/\\\\]${tier}[/\\\\])`).test(out)
);
if (missing.length > 0) {
  console.error(`qa-06 guard: Playwright project(s) ${missing.join(', ')} resolve to zero tests.`);
  console.error(out);
  process.exit(1);
}
console.log(
  `qa-06 guard: all ${projects.length} projects (${projects.join(', ')}) resolve to at least one test.`
);
