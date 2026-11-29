#!/usr/bin/env node
// ARCH-008 (6.1): complexity-budget gate — fails CI when a file exceeds the
// per-path line budgets committed in scripts/file-budgets.json. Landed with
// the App.tsx / admin.service.ts splits so the gate is green from the start;
// budgets only ever tighten as refactors land (they must never be raised to
// paper over growth — split the file instead).

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(join(fileURLToPath(import.meta.url), '..', '..'));
const budgetsPath = join(root, 'scripts', 'file-budgets.json');

function countLines(text) {
  return text.replace(/\r\n/g, '\n').split('\n').length;
}

const budgets = JSON.parse(readFileSync(budgetsPath, 'utf8'));
const entries = Array.isArray(budgets.files) ? budgets.files : [];

const failures = [];
let checked = 0;
for (const entry of entries) {
  const filePath = join(root, entry.path);
  let text;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch {
    // Missing files are not the budget gate's job (other gates catch that).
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

if (failures.length > 0) {
  console.error('File-budget gate FAILED:');
  for (const f of failures) console.error('  ' + f);
  process.exitCode = 1;
} else {
  console.log(`File-budget gate passed: ${checked} path(s) within their line budgets.`);
}
