// Tier-1 least-privilege DB role checks (Phase 6 item 6.20, qa-04).
// When the harness provisions a dedicated app role (E2E_APP_ROLE +
// E2E_APP_ROLE_PASSWORD, wired in CI), the API and this suite's app
// connection run as `clothmarket_app` — a NOSUPERUSER / NOCREATEDB /
// NOCREATEROLE / NOBYPASSRLS member of the `clothmarket` role. This spec
// asserts, straight on the database socket, that the role attributes are
// clean and that FORCE RLS plus migration 013's least-privilege grants
// actually constrain the app connection: unscoped reads see nothing,
// cross-tenant reads see nothing, platform tables reject writes, and
// tenant-scoped reads still return the tenant's own rows.
//
// When the app connection falls back to a super-capable role (local default
// without E2E_APP_ROLE, or app URL === super URL), every check skips with a
// warning — superusers bypass GRANT checks and RLS, so the negatives would
// be meaningless. CI flips the env so this suite doubles as the RLS/grant
// regression gate for the whole run.
import { expect, test } from '@playwright/test';
import { Pool } from 'pg';

// Demo tenant seeded by 003_dev_seed.sql; the OTHER id mirrors the constant
// the API e2e suite (apps/api/scripts/e2e.ts) uses for its second tenant.
const DEMO_TENANT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT_ID = '22222222-2222-4222-8222-222222222222';

// Lazy: resolved in beforeAll — `playwright test --list` collects spec files
// WITHOUT running global-setup, so a module-level throw would break the
// qa-06 empty-tier guard for every project.
let appUrl = '';
let superUrl = '';
let skipReason: string | null = null;

test.beforeAll(async () => {
  appUrl = process.env.E2E_APP_URL ?? '';
  superUrl = process.env.E2E_SUPER_URL ?? '';
  if (!appUrl || !superUrl) {
    skipReason = 'E2E_APP_URL/E2E_SUPER_URL missing — global-setup did not run.';
    console.warn(`[t1-least-privilege] skipping: ${skipReason}`);
    return;
  }
  const appUser = new URL(appUrl).username;
  const superUser = new URL(superUrl).username;

  if (appUser === superUser) {
    skipReason = 'E2E_APP_URL and E2E_SUPER_URL use the same role';
  } else {
    // Without E2E_APP_ROLE the app URL keeps its configured role, which can
    // be a cluster superuser (e.g. CI's legacy POSTGRES_USER: clothmarket).
    // A superuser bypasses RLS and grants, so every negative below would
    // fail for the wrong reason — skip instead.
    const pool = new Pool({ connectionString: superUrl, max: 1 });
    try {
      const res = await pool.query<{ rolsuper: boolean }>(
        `SELECT rolsuper FROM pg_roles WHERE rolname = $1`,
        [appUser]
      );
      if (res.rows[0]?.rolsuper) {
        skipReason = `app role ${appUser} is a cluster superuser (E2E_APP_ROLE not provisioned)`;
      }
    } finally {
      await pool.end();
    }
  }

  if (skipReason) {
    console.warn(
      `[t1-least-privilege] skipping: ${skipReason} — set E2E_APP_ROLE / ` +
        'E2E_APP_ROLE_PASSWORD in CI so the least-privilege checks enforce.'
    );
    return;
  }

  // Non-vacuous fixtures, seeded through the SUPER connection (the app role
  // cannot write platform rows): a second tenant plus one order per tenant.
  const pool = new Pool({ connectionString: superUrl, max: 1 });
  try {
    await pool.query(
      `INSERT INTO tenants (id, slug, name, status)
       VALUES ($1, 'lp-other', 'LP Other Tenant', 'approved')
       ON CONFLICT DO NOTHING`,
      [OTHER_TENANT_ID]
    );
    await pool.query(
      `INSERT INTO orders (id, tenant_id, number, source, status, total_paisa)
       VALUES
         (gen_random_uuid(), $1, 'LP-DEMO-ORDER', 'storefront', 'pending', 1000),
         (gen_random_uuid(), $2, 'LP-OTHER-ORDER', 'storefront', 'pending', 2000)
       ON CONFLICT DO NOTHING`,
      [DEMO_TENANT_ID, OTHER_TENANT_ID]
    );
  } finally {
    await pool.end();
  }
});

test.describe('t1-least-privilege', () => {
  test('app role has no superuser/createdb/bypassrls attributes', async () => {
    test.skip(Boolean(skipReason), skipReason ?? '');
    const pool = new Pool({ connectionString: appUrl, max: 1 });
    try {
      const res = await pool.query<{
        rolsuper: boolean;
        rolbypassrls: boolean;
        rolcreatedb: boolean;
      }>(`SELECT rolsuper, rolbypassrls, rolcreatedb FROM pg_roles WHERE rolname = current_user`);
      expect(res.rows).toHaveLength(1);
      expect(res.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, rolcreatedb: false });
    } finally {
      await pool.end();
    }
  });

  test('unscoped RLS read returns zero rows (FORCE RLS fails closed)', async () => {
    test.skip(Boolean(skipReason), skipReason ?? '');
    const pool = new Pool({ connectionString: appUrl, max: 1 });
    try {
      // No app.tenant_id set: the orders policy (tenant_id = current GUC)
      // excludes every row, even though the super-seeded orders exist.
      const res = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::bigint::text AS count FROM orders`
      );
      expect(res.rows[0]?.count).toBe('0');
    } finally {
      await pool.end();
    }
  });

  test('cross-tenant RLS read is blocked (scoped to tenantA, tenantB rows invisible)', async () => {
    test.skip(Boolean(skipReason), skipReason ?? '');
    const pool = new Pool({ connectionString: appUrl, max: 1 });
    const client = await pool.connect();
    try {
      // Transaction-local GUC: a set_config in autocommit reverts at the end
      // of its own statement, and a same-statement CTE set is not visible to
      // RLS policy evaluation — only an explicit transaction scopes the
      // follow-up reads (verified empirically). The OTHER tenant's seeded
      // order exists but must be invisible: the policy pins tenant_id to the
      // GUC, so the WHERE clause can only match rows that would already
      // violate it.
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [DEMO_TENANT_ID]);
      const res = await client.query<{ count: string }>(
        `SELECT COUNT(*)::bigint::text AS count FROM orders WHERE tenant_id = $1`,
        [OTHER_TENANT_ID]
      );
      await client.query('ROLLBACK');
      expect(res.rows[0]?.count).toBe('0');
    } finally {
      client.release();
      await pool.end();
    }
  });

  test('app role cannot INSERT into tenants (013 grants SELECT only)', async () => {
    test.skip(Boolean(skipReason), skipReason ?? '');
    const pool = new Pool({ connectionString: appUrl, max: 1 });
    try {
      let error: unknown;
      try {
        await pool.query(
          `INSERT INTO tenants (slug, name, status) VALUES ($1, 'LP Negative Tenant', 'pending')`,
          [`lp-neg-${Date.now().toString(36)}`]
        );
      } catch (err) {
        error = err;
      }
      const code = (error as { code?: string } | undefined)?.code;
      expect(code).toBe('42501'); // insufficient_privilege
    } finally {
      await pool.end();
    }
  });

  test('scoped RLS read returns the tenant own rows (positive control)', async () => {
    test.skip(Boolean(skipReason), skipReason ?? '');
    const pool = new Pool({ connectionString: appUrl, max: 1 });
    const client = await pool.connect();
    try {
      // Explicit transaction scoping (see the cross-tenant test note).
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [DEMO_TENANT_ID]);
      const orders = await client.query<{ count: string }>(
        `SELECT COUNT(*)::bigint::text AS count FROM orders WHERE tenant_id = $1`,
        [DEMO_TENANT_ID]
      );
      // products is scoped by the same GUC — the demo seed rows are visible.
      const products = await client.query<{ count: string }>(
        `SELECT COUNT(*)::bigint::text AS count FROM products`
      );
      await client.query('ROLLBACK');
      expect(Number(orders.rows[0]?.count)).toBeGreaterThanOrEqual(1);
      expect(Number(products.rows[0]?.count)).toBeGreaterThanOrEqual(2);
    } finally {
      client.release();
      await pool.end();
    }
  });
});

test.afterAll(() => {
  // SYS3-TST-002: this spec is the only DB-level NEGATIVE RLS/GRANT gate in the
  // gate battery. In CI it must never silently skip — a super-capable app-role
  // fallback (E2E_APP_ROLE removed, app URL downgraded to a super role, or the
  // role provisioned as superuser) would keep the browser-e2e job green while
  // the tenant-isolation gate vanishes. Promote any skip to a hard failure.
  if (process.env.CI && skipReason) {
    throw new Error(`t1-least-privilege must not skip in CI: ${skipReason}`);
  }
});
