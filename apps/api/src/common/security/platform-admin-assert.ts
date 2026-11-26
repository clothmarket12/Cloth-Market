import { normalizePhone } from '@clothmarket/shared';

/**
 * DB-001 guard: production must never serve a platform admin that was not
 * explicitly provisioned out-of-band (scripts/admin.ts / PLATFORM_ADMIN_PHONES).
 * Called from main.ts bootstrap; mirrored in scripts/migrate.ts.
 */
export function parseProvisionedAdminPhones(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((part) => normalizePhone(part.trim()))
    .filter(Boolean);
}

export async function assertProvisionedPlatformAdmins(
  dataSource: { query: (sql: string) => Promise<unknown> },
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  // Same mode semantics as validateRuntimeEnv: only development/test skip.
  if (env.NODE_ENV === 'development' || env.NODE_ENV === 'test') return;
  const provisioned = new Set(parseProvisionedAdminPhones(env.PLATFORM_ADMIN_PHONES));
  const rows = (await dataSource.query(
    'SELECT phone FROM users WHERE is_platform_admin = true'
  )) as { phone: string }[];
  const unprovisioned = rows
    .map((row) => row.phone)
    .filter((phone) => !provisioned.has(normalizePhone(phone)));
  if (unprovisioned.length > 0) {
    throw new Error(
      'Refusing to boot: platform admin account(s) not listed in PLATFORM_ADMIN_PHONES: ' +
        `${unprovisioned.join(', ')}. Provision them explicitly with ` +
        "'pnpm --filter @clothmarket/api admin:provision' or demote the account."
    );
  }
}
