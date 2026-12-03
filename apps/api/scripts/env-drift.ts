// ARCH-019 / DEV-018 (6.8): environment documentation drift check.
//
// Verifies the two committed env templates (.env.example for development,
// .env.production.example for production) against what the code actually
// reads, and against each other:
//
//   1. The two templates must carry IDENTICAL key sets (the union of both is
//      the documented set).
//   2. Every env var the code reads (process.env.X / import.meta.env.X /
//      metaEnv.X / env.X, plus workflow `env:` blocks and docker-compose
//      interpolation) must be documented in the templates — otherwise exit 1.
//   3. Every documented key must be read somewhere in code, CI or compose —
//      otherwise exit 1 (dead keys rot; see PLATFORM_DOMAIN / DEFAULT_LOCALE
//      / GATEWAY_* which were removed with this item).
//
// Run: pnpm --filter @clothmarket/api check:env   (wired into CI's lint job)
// Self-test of the diff logic: ts-node scripts/env-drift.ts --self-test
//
// Note on false positives: keys read through a DYNAMIC env object (e.g.
// parseDbPoolConfig's `poolNumber(env, 'DB_POOL_MAX', ...)`) are not visible
// to a static regex, so they live in DYNAMIC_ENV_READ_KEYS below; likewise
// node/CI internals and workflow-internal step variables are allowlisted.

import * as assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, relative, resolve } from 'node:path';

const REPO_ROOT = resolve(__dirname, '..', '..', '..');

const DEV_TEMPLATE = resolve(REPO_ROOT, '.env.example');
const PROD_TEMPLATE = resolve(REPO_ROOT, '.env.production.example');

// ClothHub unification (2026-12-04): the Laravel services API is part of the
// same repository but documents its own environment in its own template. Its
// CI workflow (m0-foundation.yml) is verified against THAT template, not the
// root NestJS-stack templates.
const LARAVEL_DIR = '03_CODE/laravel-api';
const LARAVEL_TEMPLATE = resolve(REPO_ROOT, LARAVEL_DIR, '.env.example');
const LARAVEL_WORKFLOW = 'm0-foundation.yml';

/** [directory (repo-relative), extensions] pairs to scan for env reads. */
const SCAN_ROOTS: Array<[string, string[]]> = [
  ['apps/api/src', ['.ts']],
  ['apps/api/scripts', ['.ts']],
  ['packages/shared/src', ['.ts']],
  ['tests/e2e', ['.ts', '.mjs', '.js']],
  ['apps/web-storefront/lib', ['.ts', '.tsx']],
  ['apps/web-storefront/app', ['.ts', '.tsx']],
  ['apps/web-admin/src', ['.ts', '.tsx']],
  ['apps/web-dashboard/src', ['.ts', '.tsx']],
  ['.github/workflows', ['.yml']]
];

/** Additional single files scanned (docker-compose interpolation). */
const SCAN_FILES: string[] = ['docker-compose.yml'];

/** Directories never descended into. */
const SKIP_DIRS = new Set([
  'node_modules',
  'vendor',
  'dist',
  'build',
  '.next',
  'coverage',
  'test-results',
  'playwright-report',
  'blob-report',
  '.git'
]);

/** Template `KEY=value` lines (comments and blank lines are skipped). */
const TEMPLATE_KEY_RE = /^([A-Z][A-Z0-9_]*)=/;

/**
 * Env reads in .ts/.tsx/.js/.mjs files: process.env.X, import.meta.env.X,
 * metaEnv.X (web apps read VITE_* through a local const) and env.X (the
 * API's env-object pattern, e.g. resolveListenHost(env) -> env.HOST).
 * `\benv\.` also matches the env in `process.env.`; the alternation order
 * keeps each match counted once.
 */
const CODE_ENV_RE = /(?:process\.env|import\.meta\.env|metaEnv|\benv)\.([A-Z][A-Z0-9_]*)/g;

/** Laravel PHP env reads: env('KEY') / env("KEY") in config/ and code. */
const PHP_ENV_RE = /env\(\s*['"]([A-Z][A-Z0-9_]*)['"]/g;

/** phpunit.xml <env name="KEY" .../> entries. */
const XML_ENV_RE = /<env\s+name=["']([A-Z][A-Z0-9_]+)["']/g;

/** docker-compose-style `${VAR}` / `${VAR:?msg}` interpolation. */
const YML_INTERP_RE = /\$\{([A-Z][A-Z0-9_]+)/g;

/** Indented uppercase keys in .yml files = workflow `env:` block entries
 *  (and compose `environment:` entries). Top-level yml keys are lowercase. */
const YML_ENV_BLOCK_RE = /^[ \t]+([A-Z][A-Z0-9_]{2,})[ \t]*:/gm;

/**
 * Keys read through DYNAMIC env-object access (env[key] with a literal
 * string key), invisible to the static regexes — parseDbPoolConfig:
 * poolNumber(env, 'DB_POOL_MAX', 20), etc. Keeping them here (instead of
 * in the templates only) documents WHY they are exempt from rule 3.
 */
const DYNAMIC_ENV_READ_KEYS = new Set([
  'DB_POOL_MAX',
  'DB_POOL_IDLE_TIMEOUT_MS',
  'DB_POOL_CONNECT_TIMEOUT_MS',
  'DB_STATEMENT_TIMEOUT_MS',
  'DB_IDLE_IN_TRANSACTION_TIMEOUT_MS'
]);

/** Node/OS/CI internals and workflow-internal step variables: read (or set)
 *  by tooling, never application configuration, so they are NOT required in
 *  the templates. */
const ALLOW_UNKNOWN_READS: Record<string, string> = {
  // Node / OS / build-tool internals.
  NODE_ENV: 'node runtime; documented but set by tooling itself',
  PATH: 'node runtime',
  DEBUG: 'node/playwright debug switch',
  FORCE_COLOR: 'node color detection',
  LOCALAPPDATA: 'Windows per-user app data (scripts/migrate.ts lock dir)',
  DEV: 'vite build-mode flag (import.meta.env.DEV)',
  // CI postgres service credentials (ephemeral, service-container only).
  POSTGRES_USER: 'CI/compose postgres container username',
  POSTGRES_DB: 'CI postgres service database name',
  // Workflow-internal step variables (set and consumed inside one job).
  ACTOR: 'deploy.yml step variable (github.actor)',
  ADMIN_URL: 'restore-drill.yml step variable',
  DEPLOY_HOST: 'deploy.yml repository variable',
  DEPLOY_TAG: 'deploy.yml step variable',
  GH_TOKEN: 'release/deploy workflow token passthrough',
  GITLEAKS_ENABLE_COMMENTS: 'security.yml gitleaks action option',
  GITLEAKS_ENABLE_SUMMARY: 'security.yml gitleaks action option',
  // SYS-DEP-001/SYS-SF-001: release.yml release-gate step variables that
  // mirror the NEXT_PUBLIC_API_BASE / VITE_API_URL repository variables (the
  // real configuration keys are documented in the templates).
  PROD_NEXT_API_BASE: 'release.yml step variable (repository variable)',
  PROD_VITE_API_URL: 'release.yml step variable (repository variable)',
  // SYS2-ADM-003: release.yml dashboard-origin gate step variables — computed
  // inside the job (github.ref_type, vars.VITE_DASHBOARD_URL); the real
  // VITE_DASHBOARD_URL build key is documented in the templates.
  IS_TAG: 'release.yml step variable (startsWith github.ref, refs/tags/v)',
  PROD: 'release.yml bash PROD_VITE_DASHBOARD_URL shell-word prefix (static scan artifact)',
  PROD_VITE_DASHBOARD_URL: 'release.yml step variable (repository variable)',
  SYFT_SHA256: 'release.yml pinned syft checksum',
  SYFT_VERSION: 'release.yml pinned syft version',
  TARGET_DB: 'restore-drill.yml step variable'
};

const ALLOW_UNKNOWN_READ_PREFIXES = ['GITHUB_', 'CI'];

export function isAllowedUnknownRead(name: string): boolean {
  if (Object.prototype.hasOwnProperty.call(ALLOW_UNKNOWN_READS, name)) return true;
  return ALLOW_UNKNOWN_READ_PREFIXES.some((p) => name.startsWith(p));
}

/** Extract `KEY` names from a template file's text (comments ignored). */
export function extractTemplateKeys(content: string): Set<string> {
  const keys = new Set<string>();
  for (const line of content.split(/\r?\n/)) {
    const m = TEMPLATE_KEY_RE.exec(line.trim());
    if (m) keys.add(m[1]);
  }
  return keys;
}

/** Collect env names from one file's text (code or yml). */
export function collectEnvReads(filePath: string, content: string): Set<string> {
  const names = new Set<string>();
  const ext = extname(filePath).toLowerCase();
  if (ext === '.yml' || ext === '.yaml') {
    // Compose-style ${VAR} interpolation is only meaningful in
    // docker-compose.yml; inside workflow `run:` blocks the same syntax is
    // bash-local variables (${VERSION}, ${TAR_FLAGS[@]}), not env reads.
    const isCompose = filePath.toLowerCase().endsWith('docker-compose.yml');
    if (isCompose) {
      for (const m of content.matchAll(YML_INTERP_RE)) names.add(m[1]);
    }
    for (const m of content.matchAll(YML_ENV_BLOCK_RE)) names.add(m[1]);
  } else if (ext === '.php') {
    for (const m of content.matchAll(PHP_ENV_RE)) names.add(m[1]);
  } else if (ext === '.xml') {
    for (const m of content.matchAll(XML_ENV_RE)) names.add(m[1]);
  } else {
    for (const m of content.matchAll(CODE_ENV_RE)) names.add(m[1]);
  }
  return names;
}

/** Recursively collect code files under `dir` matching the extensions. */
export function collectFiles(dir: string, extensions: string[], out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      if (!SKIP_DIRS.has(entry)) collectFiles(full, extensions, out);
    } else if (extensions.includes(extname(entry).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

/** The whole documented set: union of both templates' keys. */
export function readDocumentedKeys(): { dev: Set<string>; prod: Set<string> } {
  if (!existsSync(DEV_TEMPLATE) || !existsSync(PROD_TEMPLATE)) {
    throw new Error(
      `env-drift: both .env.example and .env.production.example must exist (${DEV_TEMPLATE}, ${PROD_TEMPLATE})`
    );
  }
  return {
    dev: extractTemplateKeys(readFileSync(DEV_TEMPLATE, 'utf8')),
    prod: extractTemplateKeys(readFileSync(PROD_TEMPLATE, 'utf8'))
  };
}

/** Scan the repo for env reads. */
export function scanRepo(): Set<string> {
  const reads = new Set<string>();
  for (const [dir, exts] of SCAN_ROOTS) {
    for (const file of collectFiles(resolve(REPO_ROOT, dir), exts)) {
      // Never scan this file itself — its doc comment mentions the regex
      // syntax literally (process.env.X ...) and would self-report.
      if (file === __filename) continue;
      // The Laravel services-API workflow's env blocks are verified against
      // the Laravel subtree template by scanLaravel(), not the root templates.
      if (dir === '.github/workflows' && file.endsWith(LARAVEL_WORKFLOW)) continue;
      for (const name of collectEnvReads(file, readFileSync(file, 'utf8'))) reads.add(name);
    }
  }
  for (const rel of SCAN_FILES) {
    const file = resolve(REPO_ROOT, rel);
    if (existsSync(file)) {
      for (const name of collectEnvReads(file, readFileSync(file, 'utf8'))) reads.add(name);
    }
  }
  return reads;
}

/** Laravel services-API reads: the PACK'S OWN surfaces (app/routes/database/
 *  tests code, phpunit.xml) + its CI workflow. Laravel framework config files
 *  (config/, bootstrap/, vendor/) carry inline env() defaults and are handled
 *  separately by scanLaravelConfig(): their keys are exempt from the
 *  dead-key rule but never force documentation. */
export function scanLaravel(): Set<string> {
  const reads = new Set<string>();
  for (const dir of ['app', 'routes', 'database', 'tests']) {
    for (const file of collectFiles(resolve(REPO_ROOT, LARAVEL_DIR, dir), ['.php'])) {
      for (const name of collectEnvReads(file, readFileSync(file, 'utf8'))) reads.add(name);
    }
  }
  const phpunitXml = resolve(REPO_ROOT, LARAVEL_DIR, 'phpunit.xml');
  if (existsSync(phpunitXml)) {
    for (const name of collectEnvReads(phpunitXml, readFileSync(phpunitXml, 'utf8'))) reads.add(name);
  }
  const wf = resolve(REPO_ROOT, '.github', 'workflows', LARAVEL_WORKFLOW);
  if (existsSync(wf)) {
    for (const name of collectEnvReads(wf, readFileSync(wf, 'utf8'))) reads.add(name);
  }
  return reads;
}

/** env() reads in the Laravel subtree's config/ files (pack-authored config
 *  plus the framework's shipped config). Used ONLY to keep template keys
 *  documented-for-config from looking dead — see the runMain comparison. */
export function scanLaravelConfig(): Set<string> {
  const reads = new Set<string>();
  for (const file of collectFiles(resolve(REPO_ROOT, LARAVEL_DIR, 'config'), ['.php'])) {
    for (const name of collectEnvReads(file, readFileSync(file, 'utf8'))) reads.add(name);
  }
  return reads;
}

/** Workflow/CLI-local variables in the Laravel workflow (psql password
 *  passthrough), set and consumed inside the job — not app configuration. */
const LARAVEL_ALLOW_UNKNOWN_READS: Record<string, string> = {
  PGPASSWORD: 'psql CLI admin-connection password passthrough (m0-foundation.yml job-local)',
  POSTGRES_PASSWORD: 'disposable CI postgres service password (job-local)'
};

export function isAllowedLaravelRead(name: string): boolean {
  if (Object.prototype.hasOwnProperty.call(LARAVEL_ALLOW_UNKNOWN_READS, name)) return true;
  return isAllowedUnknownRead(name);
}

export interface DriftReport {
  templateMismatch: string[];
  readButUndocumented: string[];
  documentedButUnread: string[];
}

/** Pure diff: compare the documented set against the read set. */
export function compareKeys(
  reads: Set<string>,
  documented: Set<string>,
  options?: { ignoreAllowed?: boolean }
): DriftReport {
  const readButUndocumented = [...reads]
    .filter((name) => !documented.has(name))
    .filter((name) => !(options?.ignoreAllowed ?? true) || !isAllowedUnknownRead(name))
    .sort();
  const documentedButUnread = [...documented]
    .filter((name) => !reads.has(name))
    .filter((name) => !DYNAMIC_ENV_READ_KEYS.has(name))
    .sort();
  return { templateMismatch: [], readButUndocumented, documentedButUnread };
}

function formatReport(report: DriftReport, devKeys: Set<string>, prodKeys: Set<string>): string {
  const lines: string[] = [];
  if (report.templateMismatch.length) {
    lines.push(
      'Template key sets differ (.env.example vs .env.production.example) — they must stay identical:',
      ...report.templateMismatch.map((k) => '  ' + k)
    );
  }
  if (report.readButUndocumented.length) {
    lines.push(
      'Env vars READ by code/CI/compose but missing from the templates — document them in BOTH files:',
      ...report.readButUndocumented.map((k) => '  ' + k)
    );
  }
  if (report.documentedButUnread.length) {
    lines.push(
      'Template keys with NO reader anywhere (dead keys) — remove them from BOTH files:',
      ...report.documentedButUnread.map((k) => '  ' + k)
    );
  }
  if (!lines.length) {
    lines.push(
      `env-drift: OK — ${devKeys.size} documented keys, no drift between templates, code, CI and compose.`
    );
  }
  return lines.join('\n');
}

function runMain(): void {
  const { dev, prod } = readDocumentedKeys();
  const documented = new Set([...dev, ...prod]);

  const onlyDev = [...dev].filter((k) => !prod.has(k)).sort();
  const onlyProd = [...prod].filter((k) => !dev.has(k)).sort();

  const reads = scanRepo();
  const report = compareKeys(reads, documented);
  report.templateMismatch = [
    ...onlyDev.map((k) => `only in .env.example: ${k}`),
    ...onlyProd.map((k) => `only in .env.production.example: ${k}`)
  ];

  // ClothHub unification (2026-12-04): the Laravel services API keeps its own
  // template — verify it separately against the subtree + its CI workflow.
  const laravelReport = ((): DriftReport => {
    if (!existsSync(LARAVEL_TEMPLATE)) {
      return {
        templateMismatch: [],
        readButUndocumented: [],
        documentedButUnread: [`${LARAVEL_TEMPLATE} is missing (required by the Laravel services-API gate)`]
      };
    }
    const laravelTemplateKeys = extractTemplateKeys(readFileSync(LARAVEL_TEMPLATE, 'utf8'));
    const laravelReads = scanLaravel();
    const laravelConfigReads = scanLaravelConfig();
    const report = compareKeys(new Set([...laravelReads].filter((k) => !isAllowedLaravelRead(k))), laravelTemplateKeys, {
      ignoreAllowed: false
    });
    // Keys read only by config/ (framework inline defaults) are documented,
    // not dead — e.g. MAIL_*, SESSION_*, CLOTHHUB_* in config/clothhub.php.
    report.documentedButUnread = report.documentedButUnread.filter((k) => !laravelConfigReads.has(k));
    return report;
  })();

  const staleDocClaims = checkDocClaims();

  console.log(formatReport(report, dev, prod));
  if (
    laravelReport.templateMismatch.length ||
    laravelReport.readButUndocumented.length ||
    laravelReport.documentedButUnread.length
  ) {
    console.log('\nLaravel services API (03_CODE/laravel-api) env drift — vs its own .env.example:');
    if (laravelReport.templateMismatch.length) {
      console.log('  ' + laravelReport.templateMismatch.join('\n  '));
    }
    if (laravelReport.readButUndocumented.length) {
      console.log(
        '  READ by Laravel code/CI but missing from 03_CODE/laravel-api/.env.example — document them:',
        ...laravelReport.readButUndocumented.map((k) => '  ' + k)
      );
    }
    if (laravelReport.documentedButUnread.length) {
      console.log(
        '  Template keys with NO reader in Laravel code/CI (dead keys) — remove from 03_CODE/laravel-api/.env.example:',
        ...laravelReport.documentedButUnread.map((k) => '  ' + k)
      );
    }
  }
  if (staleDocClaims.length) {
    console.log('\nStale doc claims (ARCH-015, 6.5) — update these files:');
    for (const c of staleDocClaims) console.log('  ' + c);
  }
  if (
    report.templateMismatch.length ||
    report.readButUndocumented.length ||
    report.documentedButUnread.length ||
    laravelReport.templateMismatch.length ||
    laravelReport.readButUndocumented.length ||
    laravelReport.documentedButUnread.length ||
    staleDocClaims.length
  ) {
    process.exitCode = 1;
  }
}

/**
 * ARCH-015 (6.5) doc-accuracy gate: docs must not claim superseded versions
 * or stale migration ranges. Kept as a grep, not a content rule — it only
 * catches claims that were once true and no longer are.
 */
const STALE_DOC_CLAIMS: Array<[RegExp, string]> = [
  [/Next\.js 14\b/, '"Next.js 14" (current: Next.js 16)'],
  [/\bReact 18\b/, '"React 18" (current: React 19)']
];

const MIGRATIONS_DIR = resolve(REPO_ROOT, 'apps', 'api', 'migrations');

/**
 * AUD-C2-004: derive the current ledger maximum from the migrations directory
 * instead of hardcoding it. A hand-maintained "(current: 001-071)" label went
 * stale the moment migration 073 landed, so the doc-accuracy gate could not
 * detect its own drift. Reading the files here makes every future migration
 * automatically move the expected number.
 */
export function maxMigrationNumber(): number | null {
  let entries: string[];
  try {
    entries = readdirSync(MIGRATIONS_DIR);
  } catch {
    return null;
  }
  let max = 0;
  for (const name of entries) {
    const m = /^(\d{3})_.*\.sql$/.exec(name);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return max > 0 ? max : null;
}

/** Dynamically flags any "migrations 001-NNN" claim whose NNN != ledger max. */
export function staleMigrationClaims(content: string, max: number | null): string[] {
  if (max === null) return [];
  const out: string[] = [];
  const expected = '001-' + String(max).padStart(3, '0');
  const expectedDots = '001..' + String(max).padStart(3, '0');
  // Anchored to the "migrations" word so unrelated IDs (FR-ADM-001..009) do
  // not trip the gate.
  const dash = /\bmigrations\s+001-(\d{3})\b/gi;
  const dots = /\bmigrations\s+001\.\.(\d{3})\b/gi;
  for (const m of content.matchAll(dash)) {
    if (parseInt(m[1], 10) !== max) out.push(`"migrations ${m[0].replace(/^migrations\s+/i, '')}" (current: ${expected})`);
  }
  for (const m of content.matchAll(dots)) {
    if (parseInt(m[1], 10) !== max) out.push(`"migrations ${m[0].replace(/^migrations\s+/i, '')}" (current: ${expectedDots})`);
  }
  return out;
}

export function checkDocClaims(): string[] {
  const out: string[] = [];
  const maxMigration = maxMigrationNumber();
  for (const file of collectFiles(REPO_ROOT, ['.md'])) {
    const rel = relative(REPO_ROOT, file).replace(/\\/g, '/');
    // Only repository docs — skip dependency trees and local tool dirs
    // (node_modules/.next/dist are already excluded by SKIP_DIRS).
    if (rel.split('/').some((seg) => seg.startsWith('.'))) continue;
    let content: string;
    try {
      content = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const [re, label] of STALE_DOC_CLAIMS) {
      if (re.test(content)) out.push(`${rel}: claims ${label}`);
    }
    for (const claim of staleMigrationClaims(content, maxMigration)) {
      out.push(`${rel}: claims ${claim}`);
    }
  }
  return out;
}

/** Inline assertions over the pure diff logic (run with --self-test). */
function runSelfTest(): void {
  // Template parsing ignores comments/blank lines.
  const keys = extractTemplateKeys(
    '# comment\n# KEY=ignored (comment)\nPORT=3000\n\n  \nDATABASE_URL=postgres://x\n'
  );
  assert.deepEqual([...keys].sort(), ['DATABASE_URL', 'PORT']);

  // Code reads: process.env, import.meta.env, metaEnv, env-object.
  const code = collectEnvReads(
    '/repo/apps/api/src/main.ts',
    "process.env.PORT; import.meta.env.DEV; metaEnv.VITE_API_URL; env.HOST; process.env.NODE_ENV;"
  );
  assert.deepEqual([...code].sort(), ['DEV', 'HOST', 'NODE_ENV', 'PORT', 'VITE_API_URL']);

  // YML reads: compose interpolation + indented env-block keys.
  const yml = collectEnvReads(
    '/repo/docker-compose.yml',
    'services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set in .env}\n'
  );
  assert.deepEqual([...yml].sort(), ['POSTGRES_PASSWORD']);

  // Workflow run-block bash interpolation (${VERSION}) is shell-local, NOT an
  // env read; indented env-block keys still count.
  const workflow = collectEnvReads(
    '/repo/.github/workflows/ci.yml',
    'jobs:\n  build:\n    env:\n      JWT_SECRET: ci-secret\n    steps:\n      - run: tar "${TAR_FLAGS[@]}" "release/app-${VERSION}.tar.gz"\n'
  );
  assert.deepEqual([...workflow].sort(), ['JWT_SECRET']);

  // PHP/XML env reads (Laravel services API).
  const php = collectEnvReads('/repo/03_CODE/laravel-api/config/database.php', "env('DB_USERNAME', 'clothhub_app'); env(\"DB_PASSWORD\", '')");
  assert.deepEqual([...php].sort(), ['DB_PASSWORD', 'DB_USERNAME']);
  const xml = collectEnvReads('/repo/03_CODE/laravel-api/phpunit.xml', '<php><env name="DB_USERNAME" value="clothhub_app"/><env name="APP_ENV" value="testing"/></php>');
  assert.deepEqual([...xml].sort(), ['APP_ENV', 'DB_USERNAME']);

  // compareKeys: symmetric drift + allowlist + dynamic-read exemptions.
  const documented = new Set(['DATABASE_URL', 'PORT', 'DB_POOL_MAX', 'JWT_SECRET']);
  const reads = new Set(['DATABASE_URL', 'PORT', 'JWT_SECRET', 'SMS_GATEWAY_URL']);
  const report = compareKeys(reads, documented);
  assert.deepEqual(report.readButUndocumented, ['SMS_GATEWAY_URL']);
  assert.deepEqual(report.documentedButUnread, []); // DB_POOL_MAX exempt (dynamic read)

  // Allowlisted internals are not drift.
  const internal = compareKeys(new Set(['NODE_ENV', 'CI', 'GITHUB_TOKEN']), new Set(['DATABASE_URL']));
  assert.deepEqual(internal.readButUndocumented, []);
  assert.deepEqual(internal.documentedButUnread, ['DATABASE_URL']);

  console.log('env-drift self-test passed: template parsing, read extraction and diff logic verified.');
}

if (process.argv.includes('--self-test')) {
  runSelfTest();
} else {
  runMain();
}
