// Tier-3 browser E2E: the platform admin console (apps/web-admin) against real
// ephemeral servers. qa-06: tier3 was declared in playwright.config.ts but had
// zero specs, so approvals/audit/outbox had no browser coverage. Covers OTP+TOTP
// sign-in and sign-out, shop approval/suspension with durable audit entries,
// and the outbox/ops tabs.
import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { ApiClient } from '../harness/api-client.ts';
import { generateTotp, loginAdmin } from '../harness/auth.ts';
import {
  clearOtpRateLimits,
  E2E_PLATFORM_ADMIN_PHONE,
  E2E_PLATFORM_ADMIN_TOTP_SECRET,
  seedOtpChallenge
} from '../harness/db.ts';
import { uniquePhone, uniqueSlug } from '../fixtures/builders.ts';

test.setTimeout(240_000);

interface RuntimeState {
  apiUrl: string;
  superUrl: string;
  adminUrl?: string;
}

function loadRuntimeState(): RuntimeState {
  const stateFile = process.env.E2E_STATE_FILE;
  if (!stateFile || !fs.existsSync(stateFile)) {
    throw new Error(`E2E state file missing (${stateFile}) — global-setup did not run.`);
  }
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as RuntimeState;
  if (!state.adminUrl) {
    throw new Error('adminUrl missing from E2E state — web servers were not started.');
  }
  return state;
}

/** Preload a platform-admin session (skips the login card for non-login tests). */
function seedAdminSession(
  page: Page,
  accessToken: string,
  refreshToken: string | null
): Promise<unknown> {
  return page.addInitScript(
    ({ access, refresh }) => {
      localStorage.setItem('cm-admin-token', access);
      if (refresh) localStorage.setItem('cm-admin-refresh', refresh);
      else localStorage.removeItem('cm-admin-refresh');
    },
    { access: accessToken, refresh: refreshToken }
  );
}

test.describe('t3-admin', () => {
  test('platform admin signs in with OTP + TOTP and signs out', async ({ page }) => {
    const state = loadRuntimeState();
    await clearOtpRateLimits(state.superUrl, E2E_PLATFORM_ADMIN_PHONE);

    await page.goto(state.adminUrl!, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await expect(page.getByText('ClothMarket · Admin')).toBeVisible({ timeout: 60_000 });

    await page.getByRole('button', { name: /Sign in \(JWT \+ 2FA\)/ }).click();
    await page.getByPlaceholder('Admin phone').fill(E2E_PLATFORM_ADMIN_PHONE);
    await page.getByRole('button', { name: 'Request OTP' }).click();

    // Dev mode returns a devCode; requestAdminOtp prefills the OTP input.
    const hint = page.locator('p.small.muted', { hasText: 'Dev OTP code:' });
    await expect(hint).toBeVisible({ timeout: 30_000 });
    const match = /Dev OTP code:\s*(\d{6})/.exec((await hint.textContent()) ?? '');
    if (match) await page.getByPlaceholder('6-digit OTP').fill(match[1]);

    // TOTP codes are single-use per 30s step; retry across the boundary when
    // the server reports TOTP_REPLAYED. Review fix: the console renders API
    // failures as `API error: {message}` paragraphs — poll the sign-out state
    // instead of matching a nonexistent dedicated TOTP locator.
    let signedIn = false;
    for (let attempt = 0; attempt < 2 && !signedIn; attempt += 1) {
      await page
        .getByPlaceholder('TOTP 2FA code')
        .fill(generateTotp(E2E_PLATFORM_ADMIN_TOTP_SECRET));
      await page.getByRole('button', { name: 'Verify & Sign In' }).click();
      try {
        await page.getByText('Sign out (JWT)').waitFor({ timeout: 8_000 });
        signedIn = true;
      } catch {
        // SYS-UX-019: the banner is now a role=alert paragraph carrying the
        // RAW API message (the old 'API error:' prefix was removed).
        const apiError = page.locator('p.error[role="alert"]');
        if (await apiError.isVisible().catch(() => false)) {
          const text = (await apiError.textContent()) ?? '';
          // The API's replay message is 'Two-factor code already used; wait
          // for next code' — it never contains the literal 'TOTP', so the
          // old regex never matched and the replay retry never ran. Match the
          // real rendered text (plus TOTP_* codes for future messages).
          if (/already used|two-factor|TOTP/i.test(text)) {
            // Wait out the current 30s TOTP step, then retry with a fresh code.
            await page.waitForTimeout(30_000 - (Date.now() % 30_000) + 1_000);
            continue;
          }
        }
        break;
      }
    }
    expect(signedIn).toBe(true);

    await expect(page.getByText('Sign out (JWT)')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('heading', { name: 'Shops' })).toBeVisible();
    await expect(page.getByText('Audit log (newest first)')).toBeVisible();

    // adm-03 lifecycle: sign-out clears tokens and re-arms the login card.
    await page.getByRole('button', { name: /Sign out \(JWT\)/ }).click();
    await expect(page.getByText('Sign in (JWT + 2FA)')).toBeVisible({ timeout: 30_000 });
  });

  test('approves, suspends and reactivates a shop with audit entries', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl, forceFresh: true });
    await seedAdminSession(page, admin.accessToken, admin.refreshToken);

    // Register (pending) directly — approval happens in the UI.
    // APIDB-019: the shop_register OTP proving the owner phone (devCode when
    // available; otherwise seeded through the super connection).
    const shopName = `T3 Pending Shop ${Date.now().toString(36).toUpperCase()}`;
    const ownerPhone = uniquePhone('0302');
    const otpReq = await client.post<{ expiresIn: number; devCode?: string }>(
      '/auth/otp/request',
      { phone: ownerPhone, purpose: 'shop_register' }
    );
    let otpCode: string | undefined = otpReq.data?.devCode;
    if (!otpCode) {
      otpCode = '654321';
      await seedOtpChallenge(state.superUrl, ownerPhone, 'shop_register', otpCode);
    }
    const reg = await client.post<{ tenant_id?: string; id?: string }>('/shops/register', {
      slug: uniqueSlug('t3pending'),
      name: shopName,
      city: 'Karachi',
      owner_phone: ownerPhone,
      owner_name: 'T3 Owner',
      code: otpCode
    });
    expect(reg.status).toBe(201);
    const shopId = reg.data.tenant_id ?? reg.data.id;
    expect(shopId).toBeTruthy();

    await page.goto(state.adminUrl!, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await expect(page.getByRole('heading', { name: 'Shops' })).toBeVisible({ timeout: 60_000 });

    // The page renders two tables: the shops list and the audit log. The
    // shop.register audit entry's Details JSON contains the shop name, so a
    // page-wide `tr` with hasText matches both rows (strict-mode violation).
    // Scope to the first .tablewrap — the shops table.
    const row = page.locator('.tablewrap').first().locator('tr', { hasText: shopName });
    await expect(row).toBeVisible({ timeout: 30_000 });
    // exact:true — the shop name ('T3 Pending Shop …') and slug prefix
    // ('t3pending-…') both contain 'pending', so a substring match also hits
    // those cells.
    await expect(row.getByText('pending', { exact: true })).toBeVisible();

    // Approve/reactivate ask for confirmation through the in-app
    // 'Confirm action' alertdialog before the API call fires.
    await row.getByRole('button', { name: 'Approve' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(row.getByText('approved', { exact: true })).toBeVisible({ timeout: 30_000 });

    // Suspend asks for a reason through the in-app PromptModal. The modal
    // shows the question as a paragraph and labels its input 'Input value'
    // (aria-label), so the reason is filled through that label. Like
    // approve/reactivate, suspend first asks for 'Confirm action' consent.
    await row.getByRole('button', { name: 'Suspend' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByText('Suspension reason (recorded in the audit log):')).toBeVisible();
    await page.getByLabel('Input value').fill('Fraud suspicion');
    await page.getByRole('button', { name: 'OK' }).click();
    await expect(row.getByText('suspended', { exact: true })).toBeVisible({ timeout: 30_000 });

    await row.getByRole('button', { name: 'Reactivate' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(row.getByText('approved', { exact: true })).toBeVisible({ timeout: 30_000 });

    // The durable audit log (migration 043) records the actions + reason.
    await expect(page.getByRole('heading', { name: 'Audit log (newest first)' })).toBeVisible();
    await expect(page.locator('tr', { hasText: 'Fraud suspicion' })).toBeVisible();

    // Server-side confirmation via the shops list the console itself uses.
    const shops = await admin.client.request<{ data: Array<{ id: string; status: string }> }>(
      'GET',
      '/admin/shops'
    );
    expect(shops.data.data.find((s) => s.id === shopId)?.status).toBe('approved');
  });

  test('outbox and ops tabs render live metrics', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl, forceFresh: true });
    await seedAdminSession(page, admin.accessToken, admin.refreshToken);

    await page.goto(state.adminUrl!, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await expect(page.getByRole('heading', { name: 'Shops' })).toBeVisible({ timeout: 60_000 });

    await page.getByRole('button', { name: /Outbox/ }).click();
    await expect(page.getByRole('heading', { name: 'Recent events' })).toBeVisible({
      timeout: 30_000
    });
    await expect(page.locator('.kpi-card', { hasText: 'pending' })).toBeVisible();
    await expect(page.locator('.kpi-card', { hasText: 'done' })).toBeVisible();

    await page.getByRole('button', { name: /Ops/ }).click();
    await expect(page.getByRole('heading', { name: 'Outbox health' })).toBeVisible({
      timeout: 30_000
    });
    await expect(page.getByRole('heading', { name: 'API health' })).toBeVisible();
    await expect(page.getByText(/status: ok/)).toBeVisible({ timeout: 30_000 });
  });
});
