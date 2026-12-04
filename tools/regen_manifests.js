// Regenerate SHA256SUMS_CURRENT_ONLY_v3_19.txt and PACKAGE_MANIFEST_CURRENT_ONLY_v3_19.csv
// against the ACTUAL tree (SYS5-CI-001/CI-003: the shipped manifests were stale).
//
// Usage: node tools/regen_manifests.js   (from the repo root)
//
// Rules:
//   - Every path listed in the current SHA256SUMS file is recomputed.
//   - Missing paths are dropped (they must not stay pinned).
//   - NEW pack files (see EXTRA below) are appended as 'current'.
//   - The DOCUMENT_REGISTER rows for the new files are appended if absent.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const SUMS = path.join(ROOT, 'SHA256SUMS_CURRENT_ONLY_v3_19.txt');
const MANIFEST = path.join(ROOT, 'PACKAGE_MANIFEST_CURRENT_ONLY_v3_19.csv');
const REGISTER = path.join(ROOT, 'DOCUMENT_REGISTER_v3_19.csv');

const EXTRA = [
  'tools/validate_v3_18_project_control.py',
  'tools/rotate-local-superuser.js',
  '02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/IMPLEMENTATION_PRECEDENCE_v3_11.txt',
  '02_SPECIFICATIONS/ClothHub_Technical_Blueprint_v3_5/IMPLEMENTATION_PRECEDENCE_v3_10.txt',
];

// A manifest cannot list itself or its sibling manifest: their hashes are
// mutually circular (each embeds the other's hash). Drop those rows so
// `sha256sum -c` is deterministic on every regeneration.
const SELF_REFS = new Set([
  'SHA256SUMS_CURRENT_ONLY_v3_19.txt',
  'PACKAGE_MANIFEST_CURRENT_ONLY_v3_19.csv',
]);

function sha256Of(rel) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex');
}

// CI verifies the manifest against the git CHECKOUT (LF blobs, no ignored or
// untracked files). Hash the git blob when the path is tracked so a Windows
// working copy (CRLF, or local-only files) can never make the manifest
// disagree with CI. Returns null when the path is not tracked by git.
function gitBlobOf(rel) {
  const { execFileSync } = require('child_process');
  try {
    const out = execFileSync('git', ['show', ':' + rel.replace(/\\/g, '/')], {
      cwd: ROOT,
      encoding: 'buffer',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return { hash: crypto.createHash('sha256').update(out).digest('hex'), size: out.length };
  } catch {
    return null; // not tracked / no such blob
  }
}

// 1. Current sums -> recompute each listed path.
const listed = fs.readFileSync(SUMS, 'utf8').split(/\r?\n/)
  .filter(l => l.trim())
  .map(l => {
    const m = l.match(/^([0-9a-f]{64})\s+(.+)$/);
    if (!m) throw new Error('unparseable sums line: ' + l);
    return { path: m[2] };
  });

const rows = [];
for (const { path: rel } of listed) {
  if (SELF_REFS.has(rel)) {
    console.log('DROP (self/cross reference):', rel);
    continue;
  }
  const blob = gitBlobOf(rel);
  if (blob === null) {
    // Not tracked by git: CI's checkout cannot contain it, so it can never
    // verify. Drop it rather than pinning a local-only file.
    console.log('DROP (not tracked in git):', rel);
    continue;
  }
  rows.push({ path: rel, size: blob.size, sha256: blob.hash });
}

// 2. Append new pack files.
for (const rel of EXTRA) {
  if (SELF_REFS.has(rel)) continue;
  if (rows.some(r => r.path === rel)) continue;
  const blob = gitBlobOf(rel);
  if (blob === null) {
    console.log('DROP (not tracked in git):', rel);
    continue;
  }
  rows.push({ path: rel, size: blob.size, sha256: blob.hash });
}

// 3. Write sums (sorted, deterministic).
rows.sort((a, b) => a.path.localeCompare(b.path));
fs.writeFileSync(SUMS, rows.map(r => `${r.sha256}  ${r.path}`).join('\n') + '\n');

// 4. Write manifest CSV.
const csv = ['path,size_bytes,sha256,classification'];
for (const r of rows) csv.push(`${r.path},${r.size},${r.sha256},current`);
fs.writeFileSync(MANIFEST, csv.join('\r\n') + '\r\n');

// 5. Register rows for new files if absent.
let reg = fs.readFileSync(REGISTER, 'utf8');
for (const rel of EXTRA) {
  if (reg.includes(rel)) continue;
  const doc = path.basename(rel);
  reg = reg.replace(/\r?\n$/, '\r\n') + `${rel},${doc},3.19,current project control\r\n`;
}
fs.writeFileSync(REGISTER, reg);

console.log(`manifests regenerated: ${rows.length} paths (${listed.length - rows.length + EXTRA.filter(e => !listed.some(l => l.path === e)).length} dropped/added net)`);
