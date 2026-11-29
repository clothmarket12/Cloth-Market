import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { ApiClient } from './api-client.ts';
import { clearOtpRateLimits, getTenantStatus, seedOtpChallenge, E2E_PLATFORM_ADMIN_PHONE, E2E_PLATFORM_ADMIN_TOTP_SECRET } from './db.ts';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Decode(input: string): Buffer {
  const clean = input.replace(/[\s=]+/g, '').toUpperCase();
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;

  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) {
      throw new Error(`Invalid Base32 character: '${ch}'`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/**
 * Generates an RFC 6238 HMAC-SHA1 6-digit TOTP code (30s period).
 */
export function generateTotp(
  base32Secret: string,
  stepOffset = 0,
  nowMs = Date.now(),
  digits = 6
): string {
  const key = base32Decode(base32Secret);
  const counter = Math.floor(nowMs / 1000 / 30) + stepOffset;
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));

  const digest = createHmac('sha1', key).update(counterBuf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  const mod = 10 ** digits;
  return String(binary % mod).padStart(digits, '0');
}

export interface AuthUser {
  id: string;
  phone: string;
  name: string;
  email?: string | null;
  locale?: string;
  role: string;
  tenant_id?: string | null;
  is_platform_admin?: boolean;
  memberships?: Array<{
    tenantId: string;
    role: string;
    tenantName?: string;
    tenantSlug?: string;
  }>;
}

export interface LoginResult {
  accessToken: string;
  refreshToken: string;
  user: AuthUser;
  client: ApiClient;
}

export interface LoginOtpOptions {
  phone: string;
  purpose?: 'login' | 'staff_invite';
  totpSecret?: string;
  tenantId?: string;
  superUrl?: string;
  fallbackOtpCode?: string;
  clearRateLimit?: boolean;
}

export async function loginOtp(client: ApiClient, opts: LoginOtpOptions): Promise<LoginResult> {
  const purpose = opts.purpose ?? 'login';
  if (opts.clearRateLimit === true && opts.superUrl) {
    await clearOtpRateLimits(opts.superUrl, opts.phone);
  }
  const reqRes = await client.post<{ expiresIn: number; devCode?: string }>('/auth/otp/request', {
    phone: opts.phone,
    purpose
  });
  assert.equal(
    reqRes.status,
    201,
    `OTP request failed for ${opts.phone}: HTTP ${reqRes.status} ${reqRes.rawText}`
  );

  let code = reqRes.data.devCode;
  if (!code) {
    if (!opts.superUrl) {
      throw new Error('OTP devCode not returned and superUrl not provided to seed verification code');
    }
    code = opts.fallbackOtpCode ?? '654321';
    await seedOtpChallenge(opts.superUrl, opts.phone, purpose, code);
  }

  const verifyBody: Record<string, unknown> = {
    phone: opts.phone,
    purpose,
    code
  };
  if (opts.totpSecret) {
    verifyBody.totp = generateTotp(opts.totpSecret);
  }
  if (opts.tenantId) {
    verifyBody.tenant_id = opts.tenantId;
  }

  type VerifyResponse = {
    access_token: string;
    refresh_token: string;
    user: AuthUser;
    code?: string;
  };
  let verifyRes = await client.post<VerifyResponse>('/auth/otp/verify', verifyBody);
  if (verifyRes.status === 401 && verifyRes.data?.code === 'TOTP_REPLAYED' && opts.totpSecret) {
    // The shared e2e platform admin logs in from several spec files against
    // one API process. Wait for the next 30s TOTP step so the code is not a
    // replay of the previous login (F-084). The OTP challenge is still
    // valid - replay rejection happens before consumption. Single-shot: if
    // this retry also fails, the assert below reports it clearly.
    // +1s margin: timers can fire a few ms EARLY, which would land the
    // regenerated code in the same step (observed: TOTP_REPLAYED twice).
    const msToNextStep = 30_000 - (Date.now() % 30_000) + 1_000;
    await new Promise((resolve) => setTimeout(resolve, msToNextStep));
    verifyBody.totp = generateTotp(opts.totpSecret);
    verifyRes = await client.post<VerifyResponse>('/auth/otp/verify', verifyBody);
  }

  assert.equal(
    verifyRes.status,
    201,
    `OTP verify failed for ${opts.phone}: HTTP ${verifyRes.status} ${verifyRes.rawText}`
  );
  assert.ok(verifyRes.data.access_token, 'Missing access_token in OTP verify response');

  return {
    accessToken: verifyRes.data.access_token,
    refreshToken: verifyRes.data.refresh_token,
    user: verifyRes.data.user,
    client: client.withToken(verifyRes.data.access_token)
  };
}

export interface LoginAdminOptions {
  phone?: string;
  totpSecret?: string;
  superUrl?: string;
  forceFresh?: boolean;
  clearRateLimit?: boolean;
}

const adminLoginCache = new Map<string, LoginResult>();

export function clearAdminLoginCache(baseUrl?: string): void {
  if (baseUrl === undefined) {
    adminLoginCache.clear();
    return;
  }
  const normalized = baseUrl.replace(/\/+$/, '');
  for (const key of adminLoginCache.keys()) {
    if (key === normalized || key.startsWith(`${normalized}|`)) {
      adminLoginCache.delete(key);
    }
  }
}

export async function loginAdmin(
  client: ApiClient,
  opts: LoginAdminOptions = {}
): Promise<LoginResult> {
  const phone = opts.phone ?? E2E_PLATFORM_ADMIN_PHONE;
  const cacheKey = `${client.baseUrl}|${phone}`;

  if (!opts.forceFresh) {
    const cached = adminLoginCache.get(cacheKey);
    if (cached) {
      return {
        ...cached,
        client: client.withToken(cached.accessToken)
      };
    }
  }

  const result = await loginOtp(client, {
    phone,
    purpose: 'login',
    totpSecret:
      opts.totpSecret ??
      (phone === E2E_PLATFORM_ADMIN_PHONE ? E2E_PLATFORM_ADMIN_TOTP_SECRET : undefined),
    superUrl: opts.superUrl,
    clearRateLimit: Boolean(opts.superUrl && opts.clearRateLimit !== false)
  });
  assert.equal(
    Boolean(result.user.is_platform_admin) || result.user.role === 'admin',
    true,
    `Expected platform admin claims for ${phone}, got ${JSON.stringify(result.user)}`
  );

  adminLoginCache.set(cacheKey, result);
  return result;
}

export interface CustomerLoginResult {
  accessToken: string;
  user: { id: string; phone: string; name?: string; email?: string | null; locale?: string };
  client: ApiClient;
}

export function buildStorefrontOtpPurpose(tenantId: string): string {
  return `customer:${tenantId}`;
}

export async function loginCustomerStorefront(
  client: ApiClient,
  opts: {
    slug: string;
    phone: string;
    tenantId?: string;
    superUrl?: string;
    fallbackOtpCode?: string;
  }
): Promise<CustomerLoginResult> {
  const reqRes = await client.post<{ expires_in: number; dev_code?: string }>(
    '/storefront/otp/request',
    { slug: opts.slug, phone: opts.phone }
  );
  assert.equal(
    reqRes.status,
    201,
    `Storefront OTP request failed for ${opts.slug}: HTTP ${reqRes.status} ${reqRes.rawText}`
  );

  let code = reqRes.data.dev_code;
  if (!code) {
    if (!opts.superUrl) {
      throw new Error('Storefront OTP dev_code not returned and superUrl not provided');
    }
    let tenantId = opts.tenantId;
    if (!tenantId) {
      const tenant = await getTenantStatus(opts.superUrl, opts.slug);
      if (!tenant) {
        throw new Error(`Storefront tenant not found for slug '${opts.slug}'`);
      }
      tenantId = tenant.id;
    }
    code = opts.fallbackOtpCode ?? '654321';
    await seedOtpChallenge(opts.superUrl, opts.phone, buildStorefrontOtpPurpose(tenantId), code);
  }

  const verifyRes = await client.post<{
    access_token: string;
    user: CustomerLoginResult['user'];
  }>('/storefront/otp/verify', {
    slug: opts.slug,
    phone: opts.phone,
    code
  });
  assert.equal(
    verifyRes.status,
    201,
    `Storefront OTP verify failed: HTTP ${verifyRes.status} ${verifyRes.rawText}`
  );

  return {
    accessToken: verifyRes.data.access_token,
    user: verifyRes.data.user,
    client: client.withToken(verifyRes.data.access_token)
  };
}

export async function setAndVerifyPin(
  client: ApiClient,
  opts: { pin: string; phone?: string; tenantId?: string }
): Promise<{ elevationToken: string; expiresIn: number }> {
  const setRes = await client.post<{ updated?: boolean; ok?: boolean }>('/auth/pin/set', {
    pin: opts.pin,
    ...(opts.phone ? { phone: opts.phone } : {})
  });
  assert.equal(
    setRes.status,
    201,
    `PIN set failed: HTTP ${setRes.status} ${setRes.rawText}`
  );

  const verifyRes = await client.post<{
    elevation_token: string;
    expires_in: number;
    purpose: string;
  }>('/auth/pin/verify', {
    pin: opts.pin,
    purpose: 'pos_sensitive',
    ...(opts.phone ? { phone: opts.phone } : {}),
    ...(opts.tenantId ? { tenant_id: opts.tenantId } : {})
  });
  assert.equal(
    verifyRes.status,
    201,
    `PIN verify failed: HTTP ${verifyRes.status} ${verifyRes.rawText}`
  );
  assert.ok(verifyRes.data.elevation_token, 'Missing elevation_token');

  return {
    elevationToken: verifyRes.data.elevation_token,
    expiresIn: verifyRes.data.expires_in
  };
}

export async function enrollAndVerify2fa(
  client: ApiClient,
  opts: { phone?: string } = {}
): Promise<{ secret: string; otpauthUrl: string }> {
  const enrollRes = await client.post<{ secret: string; otpauth_url: string }>(
    '/auth/2fa/enroll',
    opts.phone ? { phone: opts.phone } : {}
  );
  assert.equal(
    enrollRes.status,
    201,
    `2FA enroll failed: HTTP ${enrollRes.status} ${enrollRes.rawText}`
  );
  const secret = enrollRes.data.secret;
  assert.ok(secret, 'Missing 2FA secret');

  const code = generateTotp(secret);
  const verifyRes = await client.post<{ valid: boolean }>('/auth/2fa/verify', {
    ...(opts.phone ? { phone: opts.phone } : {}),
    code
  });
  assert.equal(
    verifyRes.status,
    201,
    `2FA verify failed: HTTP ${verifyRes.status} ${verifyRes.rawText}`
  );
  assert.equal(verifyRes.data.valid, true, 'Expected 2FA verify valid=true');

  return {
    secret,
    otpauthUrl: enrollRes.data.otpauth_url
  };
}

export async function createSupportSession(
  adminClient: ApiClient,
  shopId: string,
  reason = 'E2E support session verification'
): Promise<{ scopedToken: string; expiresIn: number; client: ApiClient }> {
  // adm-06: support-session returns a one-time code (no token); the dashboard
  // exchanges it for the scoped JWT via POST /admin/support-session/exchange.
  const res = await adminClient.post<{ code: string; expires_in: number }>(
    `/admin/shops/${shopId}/support-session`,
    { reason }
  );
  assert.equal(
    res.status,
    201,
    `Support session creation failed: HTTP ${res.status} ${res.rawText}`
  );
  assert.ok(res.data.code, 'Missing support code');
  assert.ok(!('scoped_token' in res.data), 'support-session must not return scoped_token (adm-06)');

  const exchange = await adminClient.post<{ scoped_token: string; expires_in: number }>(
    '/admin/support-session/exchange',
    { code: res.data.code }
  );
  assert.equal(
    exchange.status,
    201,
    `Support code exchange failed: HTTP ${exchange.status} ${exchange.rawText}`
  );
  assert.ok(exchange.data.scoped_token, 'Missing scoped_token from exchange');

  return {
    scopedToken: exchange.data.scoped_token,
    expiresIn: exchange.data.expires_in,
    client: adminClient.withToken(exchange.data.scoped_token)
  };
}
