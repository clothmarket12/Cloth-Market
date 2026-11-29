// SEC-010 (Phase 6 item 6.39): offline crack-and-rehash of legacy v1 PIN
// hashes. Legacy manager_pin_hash values are unsalted SHA-256('cm_pin_v1:' +
// pin) over a 4-6 digit space — trivially crackable offline from a DB dump.
// This script:
//   1. Finds users whose hash is neither scryptv1:* nor the rejected default
//      '1234' seed hash.
//   2. Precomputes the legacy hash for every 4-6 digit PIN ONCE (~1.1M
//      entries, a few seconds), then cracks each user's hash offline.
//   3. On a hit: rewrites the row as salted scrypt via hashManagerPin — the
//      user keeps their PIN, zero UX impact. On a miss (hash outside the PIN
//      space): sets manager_pin_hash = NULL, forcing re-enrollment.
//   4. The default '1234' seed hash is always forced to NULL (verify already
//      rejects it; it must never be rehashed into a live scrypt PIN).
//   5. Dry-run by default; pass --apply to write. Plaintext PINs are never
//      logged.
//
// Usage:
//   pnpm --filter @clothmarket/api ts-node scripts/upgrade-legacy-pins.ts
//   pnpm --filter @clothmarket/api ts-node scripts/upgrade-legacy-pins.ts --apply
//
// Afterwards verify zero legacy rows:
//   SELECT count(*) FROM users
//    WHERE manager_pin_hash IS NOT NULL AND manager_pin_hash NOT LIKE 'scryptv1:%';
// Only then remove the legacy SHA-256 fallback branch in auth.service.ts
// verifyManagerPinHash.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { hashManagerPin } from '../src/modules/auth/auth.service';

const APPLY = process.argv.includes('--apply');
const LEGACY_DEFAULT_1234_HASH = createHash('sha256').update('cm_pin_v1:1234').digest('hex');

function loadDatabaseUrl(): string {
  const envUrl = process.env.DATABASE_URL;
  if (envUrl) return envUrl;
  // Same convention as the other scripts: read the repo-root .env.
  const envFile = readFileSync(resolve(__dirname, '..', '..', '..', '.env'), 'utf8');
  const match = /^DATABASE_URL=(.*)$/m.exec(envFile);
  if (!match) throw new Error('DATABASE_URL not found in environment or .env');
  return match[1];
}

async function main(): Promise<void> {
  const client = new Client({ connectionString: loadDatabaseUrl() });
  await client.connect();
  try {
    // Precompute the legacy-hash reverse map over the whole 4-6 digit space.
    const map = new Map<string, string>();
    const pad = (n: number, w: number) => String(n).padStart(w, '0');
    for (const width of [4, 5, 6]) {
      const limit = 10 ** width;
      for (let n = 0; n < limit; n++) {
        const pin = pad(n, width);
        map.set(createHash('sha256').update('cm_pin_v1:' + pin).digest('hex'), pin);
      }
    }
    console.log(`upgrade-legacy-pins: precomputed ${map.size} legacy hashes (4-6 digit space)`);

    const rows = await client.query(
      `SELECT id, phone, manager_pin_hash
         FROM users
        WHERE manager_pin_hash IS NOT NULL
          AND manager_pin_hash NOT LIKE 'scryptv1:%'`
    );
    console.log(`found ${rows.rows.length} user(s) with a legacy v1 hash (dry-run: ${!APPLY})`);
    let rehashed = 0;
    let forced = 0;
    for (const row of rows.rows as { id: string; phone: string; manager_pin_hash: string }[]) {
      const hash = row.manager_pin_hash;
      if (hash === LEGACY_DEFAULT_1234_HASH) {
        // The seeded default must never become a live scrypt PIN — verify
        // rejects it; force re-enrollment.
        forced += 1;
        if (APPLY) {
          await client.query(`UPDATE users SET manager_pin_hash = NULL, updated_at = now() WHERE id = $1`, [row.id]);
        }
        console.log(`  force re-enroll: user ${row.id} phone=${row.phone} (seeded default '1234' hash)`);
        continue;
      }
      const pin = map.get(hash);
      if (pin === undefined) {
        forced += 1;
        if (APPLY) {
          await client.query(`UPDATE users SET manager_pin_hash = NULL, updated_at = now() WHERE id = $1`, [row.id]);
        }
        console.log(`  force re-enroll: user ${row.id} phone=${row.phone} (hash outside the 4-6 digit space)`);
        continue;
      }
      rehashed += 1;
      if (APPLY) {
        await client.query(`UPDATE users SET manager_pin_hash = $2, updated_at = now() WHERE id = $1`, [
          row.id,
          hashManagerPin(pin)
        ]);
      }
      console.log(`  rehashed: user ${row.id} phone=${row.phone} -> scryptv1 (kept their PIN)`);
    }
    console.log(`summary: ${rehashed} rehashed (PIN preserved), ${forced} forced re-enrollment`);
    if (!APPLY) console.log('dry-run — pass --apply to write');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('upgrade-legacy-pins failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
