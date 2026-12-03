// Rotate the LOCAL PostgreSQL superuser password (SYS5-SEC-004).
//
// Usage: node tools/rotate-local-superuser.js   (from the repo root)
//
// What it does:
//   1. Reads PG_SUPER_URL from .env (never prints it).
//   2. Generates a fresh random 32-hex-char password.
//   3. Connects with the CURRENT credentials and runs
//      ALTER ROLE <superuser> PASSWORD '<new>'.
//   4. Rewrites PG_SUPER_URL in .env with the new password (URL-encoded).
//   5. Verifies: NEW credentials connect; OLD credentials must fail.
//
// LOCAL DEV ONLY. Production credentials must come from a secrets manager,
// never from .env (see docs/Credential-Rotation.md and CLAUDE.md).
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const { Client } = require('pg');

const ENV_PATH = require('path').join(__dirname, '..', '.env');

function readEnv() {
  const text = fs.readFileSync(ENV_PATH, 'utf8');
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i > 0) out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return { text, out };
}

function toConfig(urlString) {
  const u = new URL(urlString);
  if (u.protocol !== 'postgres:') throw new Error('PG_SUPER_URL must be postgres://...');
  return {
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    host: u.hostname,
    port: Number(u.port || 5432),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
  };
}

async function connect(cfg, label) {
  const c = new Client({ ...cfg, connectionTimeoutMillis: 5000 });
  try {
    await c.connect();
    await c.query('SELECT 1');
    return c;
  } catch (e) {
    if (label === 'old-must-fail') return null; // expected
    throw new Error(`connect (${label}) failed: ${e.message}`);
  }
}

async function main() {
  const { text, out } = readEnv();
  if (!out.PG_SUPER_URL) throw new Error('PG_SUPER_URL not found in .env');
  const cfg = toConfig(out.PG_SUPER_URL);
  const oldPassword = cfg.password;

  const admin = await connect(cfg, 'old-credentials');
  const role = cfg.user;
  const newPassword = crypto.randomBytes(16).toString('hex');

  await admin.query(`ALTER ROLE ${role} PASSWORD '${newPassword}'`);
  await admin.end();

  // Rewrite .env with the new password, URL-encoded. The URL API handles
  // passwords that contain reserved characters (an earlier split-on-'@'
  // rewrite corrupted the URL when the old password contained '@').
  const next = new URL(out.PG_SUPER_URL);
  next.password = encodeURIComponent(newPassword);
  const newUrl = next.toString();
  if (newUrl === out.PG_SUPER_URL) throw new Error('URL rewrite did not change the password segment');
  fs.writeFileSync(ENV_PATH, text.replace(out.PG_SUPER_URL, newUrl));

  // Verify new works, old fails.
  const fresh = await connect({ ...cfg, password: newPassword }, 'new-credentials');
  console.log('PASS: superuser role "' + role + '" password rotated; new credentials connect');
  await fresh.end();
  const stale = await connect({ ...cfg, password: oldPassword }, 'old-must-fail');
  if (stale) {
    await stale.end();
    throw new Error('OLD credentials still connect after rotation — aborting');
  }
  console.log('PASS: old credentials rejected');
  console.log('Note: update any other local consumer that embeds the old superuser password (none known beyond .env PG_SUPER_URL).');
}

main().catch((e) => {
  console.error('FAIL: ' + e.message);
  process.exit(1);
});
