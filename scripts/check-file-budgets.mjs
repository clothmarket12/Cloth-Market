#!/usr/bin/env node
// ARCH-008 (6.1): complexity-budget gate — fails CI when a file exceeds the
// per-path line budgets committed in scripts/file-budgets.json. Landed with
// the App.tsx / admin.service.ts splits so the gate is green from the start;
// budgets only ever tighten as refactors land (they must never be raised to
// paper over growth — split the file instead).

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(join(fileURLToPath(import.meta.url), '..', '..'));
const budgetsPath = join(root, 'scripts', 'file-budgets.json');

function countLines(text) {
  return text.replace(/\r\n/g, '\n').split('\n').length;
}

const budgets = JSON.parse(readFileSync(budgetsPath, 'utf8'));
const entries = Array.isArray(budgets.files) ? budgets.files : [];
const budgetedPaths = new Set(entries.map((e) => e.path.split('\\').join('/')));

const failures = [];
let checked = 0;
for (const entry of entries) {
  const filePath = join(root, entry.path);
  let text;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch {
    // AUD-C1-052: a budgeted path that no longer exists silently removes its
    // protection. Deleting or renaming a budgeted file must remove the budget
    // entry in the SAME commit — fail loudly here instead. The only exception
    // is paths an explicit allowlist marks as not-yet-created.
    const allowMissing = Array.isArray(budgets.allowMissing) && budgets.allowMissing.includes(entry.path);
    if (allowMissing) continue;
    failures.push(`${entry.path}: budgeted path is missing — remove its budget entry (or add it to allowMissing) in the same commit`);
    continue;
  }
  checked += 1;
  const lines = countLines(text);
  if (lines > entry.maxLines) {
    failures.push(`${entry.path}: ${lines} lines exceeds the ${entry.maxLines}-line budget (split the file)`);
  } else if (process.env.BUDGET_VERBOSE) {
    console.log(`  ok: ${entry.path} (${lines}/${entry.maxLines} lines)`);
  }
}

// AUD-C4-030: coverage ratchet. A path budget is only as good as its list —
// files that were never added (the mobile screens/widgets surface in
// particular) could grow without limit while this gate stayed green. Any
// matching file above the scan threshold with no explicit budget entry fails,
// mirroring the coverage ratchet's missing-module detection (C3-033).
const scanDirs = Array.isArray(budgets.scan) ? budgets.scan : [];
function walkFiles(dir, exts) {
  const found = [];
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return found;
  }
  for (const name of names) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) found.push(...walkFiles(full, exts));
    else if (exts.some((ext) => name.endsWith(ext))) found.push(full);
  }
  return found;
}
for (const scan of scanDirs) {
  const exts = Array.isArray(scan.extensions) && scan.extensions.length > 0 ? scan.extensions : ['.dart'];
  for (const full of walkFiles(join(root, scan.dir), exts)) {
    const rel = full.slice(root.length + 1).split('\\').join('/');
    if (budgetedPaths.has(rel)) continue;
    // SYS4-TST-003: the web/api scan surfaces keep their unit suites co-located
    // (*.test.* / *.spec.*). The complexity budget targets shipped source, not
    // test fixtures, so skip them (mirrors the coverage ratchet's source
    // filter; the Dart mobile scans are unaffected — no such files under lib/).
    if (/\.(test|spec)\.[jt]sx?$/.test(rel)) continue;
    const lines = countLines(readFileSync(full, 'utf8'));
    if (lines > scan.maxLines) {
      failures.push(`${rel}: ${lines} lines exceeds the ${scan.maxLines}-line scan threshold and has no budget entry (add a budget or split the file)`);
    } else if (process.env.BUDGET_VERBOSE) {
      console.log(`  scan ok: ${rel} (${lines}/${scan.maxLines} lines, unbudgeted)`);
    }
  }
}

if (failures.length > 0) {
  console.error('File-budget gate FAILED:');
  for (const f of failures) console.error('  ' + f);
  process.exitCode = 1;
} else {
  console.log(`File-budget gate passed: ${checked} path(s) within their line budgets.`);
}
