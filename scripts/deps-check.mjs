// DEV-018 (6.7): workspace dependency-usage gate.
//
// Runs depcheck over every Node workspace package and fails when a declared
// dependency has zero imports (unused) or a used package is undeclared
// (missing). CLI-only tooling (tsc/ts-node/oxlint/vitest runners), transitive
// NestJS peers (rxjs), and type shims (@types/*) are per-package ignores —
// the same way a human reviewer would read the package.json.
//
// apps/mobile is a Flutter/Dart package (no package.json) and is excluded by
// default; Dart deps are governed by `flutter pub deps` instead.
//
// Run: pnpm deps:check  (wired into .github/workflows/ci.yml lint/type job)

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const depcheck = require('depcheck');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Per-package configuration. `ignores.dependencies` / `ignores.devDependencies`
// are minimatch patterns applied to the dependency NAME (exact string match
// also works).
const PACKAGES = [
  {
    dir: 'apps/api',
    name: '@clothmarket/api',
    ignores: {
      // NestJS pulls rxjs transitively; the app never imports it directly.
      dependencies: ['rxjs'],
      // CLI runners: nest (CLI), ts-node (suite scripts), tsc; schematics are
      // nest-cli plugins; @types/* are compile-time shims.
      devDependencies: ['@nestjs/cli', '@nestjs/schematics', 'ts-node', 'typescript', '@types/*']
    }
  },
  {
    dir: 'apps/web-dashboard',
    name: '@clothmarket/web-dashboard',
    ignores: {
      dependencies: [],
      // jsdom is referenced by string in vitest.config.ts; oxlint + tsc are
      // CLI-only; @types/* are compile-time shims.
      devDependencies: ['jsdom', 'oxlint', 'typescript', '@types/*']
    }
  },
  {
    dir: 'apps/web-admin',
    name: '@clothmarket/web-admin',
    ignores: {
      dependencies: [],
      devDependencies: ['jsdom', 'oxlint', 'typescript', '@types/*']
    }
  },
  {
    dir: 'apps/web-storefront',
    name: '@clothmarket/web-storefront',
    ignores: {
      dependencies: [],
      // tsc is CLI-only; @types/* are compile-time shims.
      devDependencies: ['typescript', '@types/*']
    }
  },
  {
    dir: 'packages/shared',
    name: '@clothmarket/shared',
    ignores: {
      dependencies: [],
      devDependencies: ['typescript', '@types/*']
    }
  },
  {
    dir: 'tests/e2e',
    name: '@clothmarket/e2e',
    ignores: {
      dependencies: [],
      devDependencies: ['typescript', '@types/*']
    }
  }
];

const COMMON_IGNORE_DIRS = [
  'node_modules',
  'dist',
  'build',
  '.next',
  'coverage',
  'test-results',
  'playwright-report',
  'blob-report',
  '.git'
];

let failed = false;

for (const pkg of PACKAGES) {
  const dir = path.join(root, pkg.dir);
  const options = {
    ignoreDirs: COMMON_IGNORE_DIRS,
    ignoreMatches: [
      ...(pkg.ignores.dependencies ?? []),
      ...(pkg.ignores.devDependencies ?? [])
    ]
  };
  let results;
  try {
    results = await depcheck(dir, options);
  } catch (err) {
    console.error(`deps:check FAIL ${pkg.name}: depcheck threw: ${err?.message ?? err}`);
    failed = true;
    continue;
  }
  // depcheck's ignoreMatches ignores across BOTH lists; re-apply the
  // per-list distinction so a dep in the wrong list still fails.
  const unusedDeps = (results.dependencies ?? []).filter((d) => !matchesAny(d, pkg.ignores.dependencies ?? []));
  const unusedDevDeps = (results.devDependencies ?? []).filter((d) => !matchesAny(d, pkg.ignores.devDependencies ?? []));
  const missing = results.missing ?? {};

  const problems = [];
  if (unusedDeps.length) problems.push(`unused dependencies: ${unusedDeps.join(', ')}`);
  if (unusedDevDeps.length) problems.push(`unused devDependencies: ${unusedDevDeps.join(', ')}`);
  const missingNames = Object.keys(missing);
  if (missingNames.length) {
    problems.push(`missing from package.json: ${missingNames.map((m) => `${m} (${missing[m].join(', ')})`).join('; ')}`);
  }
  if (problems.length) {
    failed = true;
    console.error(`deps:check FAIL ${pkg.name} (${pkg.dir}):\n  - ${problems.join('\n  - ')}`);
  } else {
    console.log(`deps:check OK   ${pkg.name} (${pkg.dir}): no orphan or missing dependencies`);
  }
}

if (failed) {
  console.error(
    '\ndeps:check failed: remove the orphaned packages or add them to the per-package\n' +
      'ignores in scripts/deps-check.mjs (with a comment explaining why they are exempt).'
  );
  process.exit(1);
}
console.log('deps:check passed: every declared dependency is imported somewhere.');

/** True when `name` matches any minimatch pattern (exact names always match). */
function matchesAny(name, patterns) {
  return patterns.some((p) => {
    if (p === name) return true;
    if (!p.includes('*')) return false;
    // minimatch-style: '*' spans one path segment ('@types/node'), '**' spans all.
    const regex = new RegExp('^' + p.split('**').map((s) => s.split('*').map(escapeRegex).join('[^/]*')).join('.*') + '$');
    return regex.test(name);
  });
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
