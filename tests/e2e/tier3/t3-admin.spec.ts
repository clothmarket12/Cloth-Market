// Tier-3 browser E2E: the platform admin console (apps/web-admin) against real
// ephemeral servers. qa-06: tier3 was declared in playwright.config.ts but had
// zero specs, so approvals/audit/outbox had no browser coverage. Covers OTP+TOTP
// sign-in and sign-out, shop approval/suspension with durable audit entries,
// the outbox/ops tabs, and — SYS2-TST-005 / SYS2-ADM-004 — the money-adjacent
// Billing tab: plan create/deactivate visible on the public catalogue, an
// admin-driven shop plan change asserted through the API, and the on-demand
// dunning pass with its audit row.
//
// SYS-ADM-008 / SYS2-ADM-004: the five weightiest tier-3 admin flows now have
// real browser coverage (previously vitest/API-suite-only) — dispute remedy
// refund, content ban suspending the shop, user block + blocked-login, the
// audit CSV export download, and the cross-origin support deep link. They seed
// shops/orders/disputes/reports through the harness builders below.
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
import {
  checkoutStorefrontOrder,
  createApprovedShop,
  createProductWithVariant,
  createShippingZone,
  createStorefrontContentReport,
  createStorefrontDispute,
  deliverStorefrontCodOrder,
  uniquePhone,
  uniqueSlug
} from '../fixtures/builders.ts';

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
    // SYS3-ADM-001 boot gate: without a token the shell renders the OTP+2FA
    // login card directly (no toggle) — the 'ClothMarket · Admin' shell
    // heading appears after sign-in. Assert the login surface here.
    await expect(page.getByPlaceholder('Admin phone')).toBeVisible({ timeout: 60_000 });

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
      const verifyResp = page.waitForResponse(
        (r) => r.url().includes('/auth/otp/verify') && r.request().method() === 'POST',
        { timeout: 15_000 }
      );
      await page.getByRole('button', { name: 'Verify & Sign In' }).click();
      let verifyInfo = 'no verify response';
      try {
        const resp = await verifyResp;
        verifyInfo = 'status=' + resp.status() + ' body=' + (await resp.text()).slice(0, 200);
      } catch {
        /* surfaced below */
      }
      console.log('admin verify:', verifyInfo);
      try {
        await page.getByText('Sign out (JWT)').waitFor({ timeout: 8_000 });
        await expect(page.getByText('ClothMarket · Admin')).toBeVisible({ timeout: 15_000 });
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

    // adm-03 lifecycle: sign-out clears tokens and re-arms the login card
    // (the SYS3-ADM-001 boot gate renders it directly — no toggle label).
    await page.getByRole('button', { name: /Sign out \(JWT\)/ }).click();
    await expect(page.getByPlaceholder('Admin phone')).toBeVisible({ timeout: 30_000 });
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
    const shopsTable = page
      .locator('.tablewrap')
      .filter({ has: page.getByRole('columnheader', { name: 'Shop', exact: true }) })
      .first();
    const row = shopsTable.locator('tr', { hasText: shopName }).first();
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

  // SYS2-ADM-001: the console's three-button model used to offer transitions
  // the guarded API rejects with 409 (Suspend on pending; Approve on deleted),
  // and reject/restore had zero console callers. This covers the two repaired
  // workflows and the disabled-state guarantees.
  test('rejects a pending shop and restores a deleted shop', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl, forceFresh: true });
    await seedAdminSession(page, admin.accessToken, admin.refreshToken);

    const shopName = `T3 Reject Shop ${Date.now().toString(36).toUpperCase()}`;
    const ownerPhone = uniquePhone('0303');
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
      slug: uniqueSlug('t3reject'),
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

    const shopsTable = page
      .locator('.tablewrap')
      .filter({ has: page.getByRole('columnheader', { name: 'Shop', exact: true }) })
      .first();
    const row = shopsTable.locator('tr', { hasText: shopName }).first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    // Suspend requires 'approved'; on a pending shop it must be disabled so
    // the operator never fires a guaranteed 409.
    await expect(row.getByRole('button', { name: 'Suspend' })).toBeDisabled();
    await expect(row.getByRole('button', { name: 'Approve' })).toBeEnabled();

    // Reject = POST /reject (pending-only). The reason prompt is pre-filled.
    await row.getByRole('button', { name: 'Reject' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByText('Rejection reason (recorded in the audit log):')).toBeVisible();
    await page.getByLabel('Input value').fill('Spam onboarding');
    await page.getByRole('button', { name: 'OK' }).click();
    await expect(row.getByText('suspended', { exact: true })).toBeVisible({ timeout: 30_000 });

    // Soft-delete through the API, then restore from the Deleted filter.
    const del = await admin.client.post(`/admin/shops/${shopId}/delete`, { reason: 'T3 restore case' });
    expect(del.status).toBeLessThan(300);

    await page.getByRole('button', { name: 'Deleted', exact: true }).click();
    const deletedRow = shopsTable.locator('tr', { hasText: shopName }).first();
    await expect(deletedRow).toBeVisible({ timeout: 30_000 });
    await expect(deletedRow.getByText('deleted', { exact: true })).toBeVisible();
    // Approve/Suspend are invalid from 'deleted'; Restore is the only action.
    await expect(deletedRow.getByRole('button', { name: 'Approve' })).toBeDisabled();
    await expect(deletedRow.getByRole('button', { name: 'Suspend' })).toBeDisabled();
    await deletedRow.getByRole('button', { name: 'Restore' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();

    // The restored shop leaves the Deleted filter; confirm it is approved.
    await page.getByRole('button', { name: 'All', exact: true }).click();
    const restoredRow = shopsTable.locator('tr', { hasText: shopName }).first();
    await expect(restoredRow.getByText('approved', { exact: true })).toBeVisible({ timeout: 30_000 });

    const shops = await admin.client.request<{ data: Array<{ id: string; status: string }> }>(
      'GET',
      '/admin/shops',
      { query: { include_deleted: true } }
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

  // SYS2-TST-005 / SYS2-ADM-004: the Billing tab owns plan CRUD, shop
  // subscriptions and the dunning pass. Everything is exercised through the
  // console (not a shortcut API call) and then asserted on the API side.
  test('billing tab creates/deactivates a plan, changes a shop plan and runs dunning', async ({
    page
  }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl, forceFresh: true });
    // A freshly approved shop has no subscription yet; the admin console's
    // Subscribe form therefore skips the cancellation-reason field.
    const shop = await createApprovedShop(client, {
      superUrl: state.superUrl,
      adminClient: admin.client
    });
    await seedAdminSession(page, admin.accessToken, admin.refreshToken);

    await page.goto(state.adminUrl!, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await page.getByRole('button', { name: /Billing/ }).click();
    await expect(page.getByRole('heading', { name: 'Billing' })).toBeVisible({ timeout: 60_000 });

    // ---- adm-10: create a plan through the PlanFormModal ----
    const planName = `T3 Billing Plan ${Date.now().toString(36).toUpperCase()}`;
    await page.getByRole('button', { name: 'New plan' }).click();
    const planDialog = page.getByRole('dialog', { name: 'New plan' });
    await expect(planDialog).toBeVisible({ timeout: 15_000 });
    await planDialog.getByLabel('Plan name').fill(planName);
    await planDialog.getByLabel('Monthly (Rs)').fill('1500');
    await planDialog.getByLabel('Yearly (Rs)').fill('15000');
    await planDialog.getByLabel('Commission (%)').fill('2');
    // The modal requires the limit fields too (empty -> form error and the
    // dialog stays open).
    await planDialog.getByLabel('Product limit').fill('1000');
    await planDialog.getByLabel('Staff limit').fill('10');
    // SYS2-TST-005 CI diagnostic: capture the plan POST's status/body so a
    // CI-only failure is self-explanatory (the dialog stays open with the
    // server's error text when the POST rejects).
    const planPost = page.waitForResponse(
      (r) => r.url().includes('/api/v1/admin/plans') && r.request().method() === 'POST',
      { timeout: 30_000 }
    );
    await planDialog.getByRole('button', { name: 'Save' }).click();
    let planPostInfo = 'no POST observed';
    try {
      const resp = await planPost;
      planPostInfo = 'status=' + resp.status() + ' body=' + (await resp.text()).slice(0, 200);
    } catch {
      /* surfaced in the toBeHidden failure below */
    }
    console.log('plan POST:', planPostInfo);
    await expect(planDialog).toBeHidden({ timeout: 30_000 });

    const plansRes = await admin.client.get<Array<{ id: string; name: string; active: boolean }>>(
      '/admin/plans'
    );
    expect(plansRes.status).toBe(200);
    const plan = plansRes.data.find((p) => p.name === planName);
    if (!plan) throw new Error(`created plan '${planName}' missing from GET /admin/plans`);
    expect(plan.active).toBe(true);

    // ---- adm-12: assign the plan to the shop from the console ----
    const billingShopsTable = page
      .locator('.tablewrap')
      .filter({ has: page.getByRole('columnheader', { name: 'Shop', exact: true }) })
      .first();
    const shopRow = billingShopsTable.locator('tr', { hasText: shop.name }).first();
    await expect(shopRow).toBeVisible({ timeout: 60_000 });
    await shopRow.getByRole('button', { name: 'Subscribe / change plan' }).click();
    const subscribeDialog = page.getByRole('dialog', { name: `Subscribe ${shop.name}` });
    await expect(subscribeDialog).toBeVisible({ timeout: 15_000 });
    await subscribeDialog.getByLabel('Plan').selectOption({ label: planName });
    // /shops/register auto-creates a Free Trial subscription (migration 023),
    // so replacing the plan requires a cancellation reason — the dialog
    // enforces it before the POST.
    await subscribeDialog
      .getByLabel('Cancellation reason for the current subscription (recorded in the audit log)')
      .fill('tier3 plan change');
    await subscribeDialog.getByRole('button', { name: 'Subscribe' }).click();
    await expect(subscribeDialog).toBeHidden({ timeout: 30_000 });
    await expect(shopRow.getByText(planName)).toBeVisible({ timeout: 30_000 });

    const detailRes = await admin.client.get<{
      planName: string;
      subscriptionStatus: string | null;
    }>(`/admin/shops/${shop.shopId}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.data.planName).toBe(planName);
    expect(detailRes.data.subscriptionStatus).toBe('active');

    // ---- adm-10: deactivating removes it from the PUBLIC catalogue ----
    const planRow = page.locator('.tablewrap').first().locator('tr', { hasText: planName });
    await planRow.getByRole('button', { name: 'Deactivate' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(planRow.getByText('inactive', { exact: true })).toBeVisible({ timeout: 30_000 });

    const publicPlans = await client.get<Array<{ id: string }>>('/plans');
    expect(publicPlans.status).toBe(200);
    expect(publicPlans.data.some((p) => p.id === plan.id)).toBe(false);

    // ---- adm-08: on-demand dunning pass + audit trail ----
    await page.getByRole('button', { name: 'Run dunning pass' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByText(/Last run .*→ dunning/)).toBeVisible({ timeout: 60_000 });

    const auditRes = await admin.client.get<{ data: Array<{ action: string }> }>(
      '/admin/audit-log',
      { query: { action: 'admin.billing.dunning_run', limit: 5 } }
    );
    expect(auditRes.status).toBe(200);
    expect(auditRes.data.data.some((e) => e.action === 'admin.billing.dunning_run')).toBe(
      true
    );
  });

  // SYS-ADM-008 (1/5): dispute remedy refund. Seeds a shop + COD order through
  // the harness, delivers it (so paid_paisa > 0 — the refund remedy rejects
  // unpaid COD orders with NOTHING_TO_REFUND), files a public dispute, then
  // drives the admin remedy flow through the console and asserts the refund.
  test('dispute remedy refund resolves an open dispute through the console', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      superUrl: state.superUrl,
      adminClient: admin.client
    });
    const product = await createProductWithVariant(shop.ownerClient, {
      pricePaisa: 349000,
      stock: 5
    });
    const zone = await createShippingZone(shop.ownerClient, { city: 'Lahore', chargePaisa: 0 });
    const phone = uniquePhone('0321');
    const order = await checkoutStorefrontOrder(client, {
      slug: shop.slug,
      items: [{ variantId: product.variants[0].id, qty: 1 }],
      customerPhone: phone,
      zoneId: zone.id
    });
    await deliverStorefrontCodOrder(shop.ownerClient, order.order);
    const dispute = await createStorefrontDispute(client, {
      slug: shop.slug,
      orderNumber: order.order.number,
      phone,
      reason: 'Item damaged in transit'
    });

    await seedAdminSession(page, admin.accessToken, admin.refreshToken);
    await page.goto(state.adminUrl!, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await expect(page.getByRole('heading', { name: 'Shops' })).toBeVisible({ timeout: 60_000 });

    await page.getByRole('button', { name: /Reports/ }).click();
    await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible({ timeout: 30_000 });

    const caseButton = page.getByRole('button', { name: `order #${order.order.number}` });
    await expect(caseButton).toBeVisible({ timeout: 30_000 });
    await caseButton.click();

    // Refund prefills the collected amount; accept it, then confirm the refund.
    await expect(page.getByRole('button', { name: 'Refund' })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Refund' }).click();
    const refundPrompt = page.getByRole('dialog', { name: 'Input required' });
    await expect(refundPrompt).toBeVisible();
    await refundPrompt.getByRole('button', { name: 'OK' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();

    // The case detail flips to resolved/refunded (outcome badge) — .first()
    // because the queue row also renders the same outcome text.
    await expect(page.getByText('refunded', { exact: true }).first()).toBeVisible({
      timeout: 30_000
    });

    // Server-side confirmation of the refund state.
    const detail = await admin.client.get<{ status: string; outcome: string; remedyPaisa: number }>(
      `/admin/reports/${dispute.id}`
    );
    expect(detail.status).toBe(200);
    expect(detail.data.status).toBe('resolved');
    expect(detail.data.outcome).toBe('refunded');
    // bigint fields serialize as strings in JSON (mrr-style) — compare numerically.
    expect(Number(detail.data.remedyPaisa)).toBeGreaterThan(0);
  });

  // SYS-ADM-008 (2/5): content ban. Files a public shop-level content report,
  // bans it through the console, and asserts the shop is suspended.
  test('content ban suspends the reported shop through the console', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      superUrl: state.superUrl,
      adminClient: admin.client
    });
    await createStorefrontContentReport(client, {
      targetType: 'shop',
      targetId: shop.slug,
      reason: 'Misleading listing'
    });

    await seedAdminSession(page, admin.accessToken, admin.refreshToken);
    await page.goto(state.adminUrl!, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await expect(page.getByRole('heading', { name: 'Shops' })).toBeVisible({ timeout: 60_000 });

    await page.getByRole('button', { name: /Reports/ }).click();
    await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible({ timeout: 30_000 });

    const caseButton = page.getByRole('button', { name: `shop #${shop.slug}` });
    await expect(caseButton).toBeVisible({ timeout: 30_000 });
    await caseButton.click();

    // Ban suspends the shop and blocks the owner account.
    await expect(page.getByRole('button', { name: 'Ban' })).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Ban' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByText('ban', { exact: true }).first()).toBeVisible({ timeout: 30_000 });

    // Server-side confirmation: the shop is suspended.
    const shops = await admin.client.get<{ data: Array<{ id: string; status: string }> }>(
      '/admin/shops'
    );
    expect(shops.status).toBe(200);
    expect(shops.data.data.find((s) => s.id === shop.shopId)?.status).toBe('suspended');
  });

  // SYS-ADM-008 (3/5): user block + blocked-login. Blocks the shop owner
  // through the console Users tab and asserts their next login is rejected
  // with USER_BLOCKED.
  test('blocking a user rejects their next login', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      superUrl: state.superUrl,
      adminClient: admin.client
    });

    await seedAdminSession(page, admin.accessToken, admin.refreshToken);
    await page.goto(state.adminUrl!, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await expect(page.getByRole('heading', { name: 'Shops' })).toBeVisible({ timeout: 60_000 });

    await page.getByRole('button', { name: /Users/ }).click();
    await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible({ timeout: 30_000 });

    await page.getByLabel('Search by name, phone or email').fill(shop.ownerPhone);
    await page.getByRole('button', { name: 'Search' }).click();
    const userRow = page.locator('tr', { hasText: shop.ownerPhone }).first();
    await expect(userRow).toBeVisible({ timeout: 30_000 });
    await userRow.getByRole('button', { name: 'Block' }).click();
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(userRow.getByText('blocked', { exact: true })).toBeVisible({ timeout: 30_000 });

    // A fresh login attempt for the blocked owner is rejected.
    await clearOtpRateLimits(state.superUrl, shop.ownerPhone);
    const req = await client.post<{ expiresIn: number; devCode?: string }>('/auth/otp/request', {
      phone: shop.ownerPhone,
      purpose: 'login'
    });
    let code = req.data?.devCode;
    if (!code) {
      code = '654321';
      await seedOtpChallenge(state.superUrl, shop.ownerPhone, 'login', code);
    }
    const verify = await client.post<{ code?: string; message?: string }>('/auth/otp/verify', {
      phone: shop.ownerPhone,
      purpose: 'login',
      code
    });
    expect(verify.status).toBe(403);
    expect(verify.data?.code).toBe('USER_BLOCKED');
  });

  // SYS-ADM-008 (4/5): audit CSV export. Registering + approving a fresh shop
  // writes shop.register / auth.otp.verify / shop.approve rows all scoped to
  // the same tenant_id, so filtering the export by that tenant yields a small
  // (under the REPORT_MAX_EXPORT_ROWS cap) deterministic CSV. Clicking Export
  // CSV must download that CSV with the expected audit rows.
  test('audit CSV export downloads the expected rows', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      superUrl: state.superUrl,
      adminClient: admin.client
    });

    await seedAdminSession(page, admin.accessToken, admin.refreshToken);
    await page.goto(state.adminUrl!, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await expect(page.getByRole('heading', { name: 'Shops' })).toBeVisible({ timeout: 60_000 });

    await page.getByLabel('Audit tenant filter').fill(shop.shopId);
    await page.getByRole('button', { name: 'Apply filters' }).click();
    // Confirm the filtered audit rows are persisted before exporting.
    await expect(page.getByText('shop.register', { exact: true })).toBeVisible({ timeout: 30_000 });

    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Export CSV' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('audit-log.csv');
    const downloadPath = await download.path();
    const csv = fs.readFileSync(downloadPath, 'utf8');
    expect(csv).toContain('at,actor,tenant_id,action,resource,reason');
    expect(csv).toContain('shop.register');
    expect(csv).toContain('shop.approve');
    expect(csv).toContain(`shop/${shop.shopId}`);
  });

  // SYS-ADM-008 (5/5): cross-origin support deep link. The admin console mints
  // a one-time support code and opens the shop dashboard on a DIFFERENT origin
  // (dashUrl); the dashboard exchanges the code and renders the audited
  // read-only session.
  test('cross-origin support deep link renders the audited read-only session', async ({ page }) => {
    const state = loadRuntimeState();
    const client = new ApiClient(state.apiUrl);

    const admin = await loginAdmin(client, { superUrl: state.superUrl });
    const shop = await createApprovedShop(client, {
      superUrl: state.superUrl,
      adminClient: admin.client
    });

    await seedAdminSession(page, admin.accessToken, admin.refreshToken);
    await page.goto(state.adminUrl!, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    await expect(page.getByRole('heading', { name: 'Shops' })).toBeVisible({ timeout: 60_000 });

    // Open the shop workspace (mints the audited support-session, adm-25).
    const shopsTable = page
      .locator('.tablewrap')
      .filter({ has: page.getByRole('columnheader', { name: 'Shop', exact: true }) })
      .first();
    const shopRow = shopsTable.locator('tr', { hasText: shop.name }).first();
    await expect(shopRow).toBeVisible({ timeout: 30_000 });
    await shopRow.getByRole('button', { name: 'Open workspace' }).click();
    await expect(page.getByText('Reason for support access (recorded in the audit log):')).toBeVisible();
    await page.getByLabel('Input value').fill('T3 support verification');
    await page.getByRole('button', { name: 'OK' }).click();
    await expect(
      page.getByRole('button', { name: 'Open Shop Dashboard (Read-only)' })
    ).toBeVisible({ timeout: 30_000 });

    // The deep link opens a NEW page on the dashboard origin; capture it and
    // assert the read-only support session renders there.
    const context = page.context();
    const popupPromise = context.waitForEvent('page', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Open Shop Dashboard (Read-only)' }).click();
    const dashPage = await popupPromise;
    await expect(dashPage.getByText(/read-only Support Session token/)).toBeVisible({
      timeout: 60_000
    });
    await expect(dashPage.getByRole('button', { name: 'Exit support session' })).toBeVisible();
  });
});
