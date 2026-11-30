// ARCH-008 (6.1) admin.service.ts split: shop half.
// Shop lifecycle (approve/suspend/register), tenant settings + onboarding,
// typed platform settings. Extracted mechanically — behavior unchanged.
import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { normalizePhone } from '@clothmarket/shared';
import { logJson } from '../../common/observability/json-log';
import { OtpService } from '../auth/otp.service';
import { ShippingRepository } from '../shipping/shipping.repository';
import { CatalogRepository } from '../catalog/catalog.repository';
import { buildOnboardingSummary, OnboardingSummary } from './onboarding.util';
import {
  maskSecretValue,
  PLATFORM_SETTINGS_SCHEMA,
  platformSettingDefault,
  resolvePlatformSettingValue,
  validatePlatformSetting
} from './settings.util';
import { DEFAULT_LOYALTY_CONFIG, LoyaltyConfig, parseLoyaltyConfig } from '../loyalty/loyalty.repository';
import { resolveAdminActorId } from './admin.util';
import type { AdminShopRecord, PlatformSettingRow } from './admin.service';

@Injectable()
export class AdminShopService {
  // Moved with the shop lifecycle: the no-database fallback shop list.
  readonly fallbackShops: AdminShopRecord[] = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      tenantId: '11111111-1111-4111-8111-111111111111',
      slug: 'demo-shop',
      name: 'Demo Clothing Store',
      city: 'Lahore',
      status: 'approved',
      suspendedReason: null,
      createdAt: new Date().toISOString()
    }
  ];

  constructor(
    @Optional() @Inject(DataSource) private readonly dataSource: DataSource | undefined = undefined,
    private readonly otp: OtpService = undefined as unknown as OtpService,
    private readonly shipping: ShippingRepository = undefined as unknown as ShippingRepository,
    private readonly catalog: CatalogRepository = undefined as unknown as CatalogRepository
  ) {}

async findShopById(shopId: string): Promise<AdminShopRecord | undefined> {
    if (!this.dataSource) {
      return this.fallbackShops.find((s) => s.id === shopId);
    }
    const rows: {
      id: string;
      slug: string;
      name: string;
      city: string | null;
      status: string;
      suspended_reason: string | null;
      created_at: string;
    }[] = await this.dataSource.query(
      `SELECT id::text AS id, slug, name, NULLIF(settings->>'city','') AS city,
              NULLIF(settings->>'suspended_reason','') AS suspended_reason,
              status::text AS status, created_at::text AS created_at
       FROM tenants
       WHERE id = $1
       LIMIT 1`,
      [shopId]
    );
    if (!rows[0]) return undefined;
    const r = rows[0];
    return {
      id: r.id,
      tenantId: r.id,
      slug: r.slug,
      name: r.name,
      city: r.city ?? '',
      status: r.status as AdminShopRecord['status'],
      suspendedReason: r.suspended_reason ?? null,
      createdAt: new Date(r.created_at).toISOString()
    };
  }

async setStatus(
    id: string,
    status: AdminShopRecord['status'],
    reason?: string | null
  ): Promise<AdminShopRecord> {
    if (this.dataSource) {
      // 013 revokes direct UPDATE on tenants from the app role; lifecycle
      // changes run through the SECURITY DEFINER function from migration 015
      // (reason support added in 022).
      try {
        const raw = await this.dataSource.query(
          'SELECT admin_set_shop_status($1, $2::shop_status, $3) AS shop',
          [id, status, reason ?? null]
        );
        // The driver returns UPDATE ... RETURNING results one level deeper than
        // plain SELECT rows; normalize either shape.
        const rows = Array.isArray(raw?.[0]) ? raw[0] : raw;
        const shop = rows?.[0]?.shop as
          | {
              id: string;
              slug: string;
              name: string;
              city: string | null;
              status: string;
              suspended_reason: string | null;
              created_at: string;
            }
          | undefined;
        if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
        return {
          id: shop.id,
          tenantId: shop.id,
          slug: shop.slug,
          name: shop.name,
          city: shop.city ?? '',
          status: shop.status as AdminShopRecord['status'],
          suspendedReason: shop.suspended_reason ?? null,
          createdAt: new Date(shop.created_at).toISOString()
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('SHOP_NOT_FOUND')) throw new HttpException('SHOP_NOT_FOUND', 404);
        // adm-14 review fix: the SQL guard throws INVALID_TRANSITION — the old
        // INVALID_SHOP_TRANSITION check never matched, so invalid lifecycle
        // transitions fell through as bare 500s.
        if (message.includes('INVALID_TRANSITION')) {
          throw new HttpException(
            { code: 'INVALID_TRANSITION', message: 'Shop cannot change status in its current state' },
            409
          );
        }
        throw err;
      }
    }
    const shop = this.fallbackShops.find((s) => s.id === id);
    if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    shop.status = status;
    shop.suspendedReason = status === 'suspended' ? (reason ?? null) : null;
    return shop;
  }

async registerShop(input: {
    slug: string;
    name: string;
    city?: string;
    ownerPhone: string;
    ownerName?: string;
    otpCode?: string;
  }): Promise<{ id: string; tenant_id: string; slug: string; name: string; status: string; owner_user_id: string }> {
    const slug = input.slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
    if (!slug || slug.length < 3 || slug.length > 30 || !/^[a-z0-9-]{3,30}$/.test(slug)) {
      throw new HttpException({ code: 'INVALID_SLUG', message: 'Valid shop slug (3-30 chars) required' }, 400);
    }
    const normalizedOwnerPhone = normalizePhone(input.ownerPhone);
    if (!normalizedOwnerPhone) {
      throw new HttpException({ code: 'INVALID_PHONE', message: 'Valid owner phone required' }, 400);
    }
    // APIDB-019: prove phone possession via a shop_register OTP before any
    // tenant/owner role is created (mirrors the staff_invite flow); the gate
    // sits above the no-database fallback so both paths are covered.
    // NB: the OTP is consumed BEFORE register_shop runs — a SLUG_TAKEN or DB
    // failure requires a fresh code for the retry, so do not move the consume
    // after the SQL later without reworking the replay story.
    if (!(await this.otp.peekVerify(normalizedOwnerPhone, 'shop_register', input.otpCode ?? ''))) {
      throw new HttpException({ code: 'OTP_INVALID', message: 'Invalid or expired verification code' }, 401);
    }
    await this.otp.consume(normalizedOwnerPhone, 'shop_register');
    if (!this.dataSource) {
      if (this.fallbackShops.some((s) => s.slug === slug)) {
        throw new HttpException({ code: 'SLUG_TAKEN', message: 'Shop slug is already taken' }, 409);
      }
      const id = randomUUID();
      const rec: AdminShopRecord = {
        id,
        tenantId: id,
        slug,
        name: input.name.trim(),
        city: input.city?.trim() ?? '',
        status: 'pending',
        suspendedReason: null,
        createdAt: new Date().toISOString()
      };
      this.fallbackShops.push(rec);
      // adm-19: shop.auto_approve genuinely changes behavior post-registration.
      if ((await this.getPlatformSettingValue('shop.auto_approve')) === 'true') {
        await this.setStatus(id, 'approved').catch(() => undefined);
      }
      return {
        id,
        tenant_id: id,
        slug: rec.slug,
        name: rec.name,
        status: rec.status,
        owner_user_id: randomUUID()
      };
    }
    try {
      const rows: {
        shop: { id?: string; tenant_id?: string; slug: string; name: string; status: string; owner_user_id: string };
      }[] = await this.dataSource.query(
        'SELECT register_shop($1, $2, $3, $4, $5) AS shop',
        [
          slug,
          input.name.trim(),
          normalizedOwnerPhone,
          input.ownerName?.trim() ?? input.name.trim(),
          input.city?.trim() ?? ''
        ]
      );
      const shop = rows[0].shop;
      const tenantId = shop.tenant_id ?? shop.id ?? '';
      let status = shop.status;
      // adm-19: auto-approve newly registered shops when the platform toggle is
      // on. A failed transition degrades to the normal pending queue.
      if ((await this.getPlatformSettingValue('shop.auto_approve')) === 'true') {
        try {
          await this.setStatus(tenantId, 'approved');
          status = 'approved';
        } catch (err) {
          logJson('warn', '[admin] auto-approve failed', { error: err instanceof Error ? err.message : String(err) });
        }
      }
      return {
        id: tenantId,
        tenant_id: tenantId,
        slug: shop.slug,
        name: shop.name,
        status,
        owner_user_id: shop.owner_user_id
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('SLUG_TAKEN') || msg.includes('23505')) {
        throw new HttpException({ code: 'SLUG_TAKEN', message: 'Shop slug is already taken' }, 409);
      }
      if (msg.includes('INVALID_SLUG') || msg.includes('23514')) {
        throw new HttpException({ code: 'INVALID_SLUG', message: 'Valid shop slug (3-30 chars) required' }, 400);
      }
      throw err;
    }
  }

async getShopSettings(tenantId: string): Promise<Record<string, unknown>> {
    if (!this.dataSource) {
      const shop = this.fallbackShops.find((s) => s.tenantId === tenantId);
      if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
      return {
        id: shop.id,
        slug: shop.slug,
        name: shop.name,
        status: shop.status,
        settings: { city: shop.city },
        tax_classes: [],
        invoice_prefix: 'INV',
        loyalty_config: DEFAULT_LOYALTY_CONFIG
      };
    }
    const rows: {
      id: string;
      slug: string;
      name: string;
      status: string;
      settings: Record<string, unknown>;
      tax_classes: unknown;
      invoice_prefix: string;
      loyalty_config: unknown;
    }[] = await this.dataSource.query(
      'SELECT id::text AS id, slug, name, status::text AS status, settings, tax_classes, invoice_prefix, loyalty_config FROM tenants WHERE id = $1 AND deleted_at IS NULL',
      [tenantId]
    );
    if (!rows[0]) throw new HttpException('SHOP_NOT_FOUND', 404);
    return { ...rows[0], loyalty_config: parseLoyaltyConfig(rows[0].loyalty_config) };
  }

async updateShopSettings(tenantId: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { name, tax_classes, invoice_prefix, loyalty_config, ...rawSettingsPatch } = patch;
    // AUD-C1-009: `extra` is a forward-compat escape hatch the controller
    // spreads into the patch. Validate it against the known settings key set
    // so typos/junk keys cannot silently persist (FORBID_NON_WHITELISTED only
    // covers the typed DTO fields, not this free-form object). Enforce string
    // values and a 10 KB total cap as well.
    const ALLOWED_SETTING_KEYS = new Set(['city', 'phone', 'address', 'logo_url', 'banner_url', 'return_policy']);
    const MAX_SETTINGS_BYTES = 10 * 1024;
    // F-025 (defense in depth): privileged/internal fields can never be written.
    const FORBIDDEN_KEYS = new Set(['suspended_reason', 'status', 'deleted_at', 'plan_id', '__proto__', 'constructor']);
    const settingsPatch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawSettingsPatch)) {
      if (FORBIDDEN_KEYS.has(k) || !ALLOWED_SETTING_KEYS.has(k)) {
        throw new HttpException({ code: 'UNKNOWN_SETTING_KEY', message: `Unknown setting key: ${k}` }, 400);
      }
      if (typeof v !== 'string') {
        throw new HttpException({ code: 'INVALID_SETTING_VALUE', message: `${k} must be a string value` }, 400);
      }
      settingsPatch[k] = v;
    }
    if (Buffer.byteLength(JSON.stringify(settingsPatch), 'utf8') > MAX_SETTINGS_BYTES) {
      throw new HttpException(
        { code: 'SETTINGS_TOO_LARGE', message: 'Settings patch must not exceed 10 KB' },
        400
      );
    }
    for (const urlKey of ['logo_url', 'banner_url'] as const) {
      const val = settingsPatch[urlKey];
      if (typeof val === 'string' && val.trim().length > 0) {
        if (!/^https?:\/\/[^\s"'<>]+$/i.test(val.trim())) {
          throw new HttpException(
            { code: 'INVALID_MEDIA_URL', message: `${urlKey} must be a valid HTTP or HTTPS URL` },
            400
          );
        }
        settingsPatch[urlKey] = val.trim();
      }
    }
    let cleanInvoicePrefix: string | null = null;
    if (invoice_prefix !== undefined && invoice_prefix !== null) {
      if (typeof invoice_prefix !== 'string' || !/^[A-Za-z0-9-]{1,10}$/.test(invoice_prefix.trim())) {
        throw new HttpException(
          { code: 'INVALID_INVOICE_PREFIX', message: 'invoice_prefix must be 1-10 alphanumeric characters or hyphens' },
          400
        );
      }
      cleanInvoicePrefix = invoice_prefix.trim().toUpperCase();
    }
    if (tax_classes !== undefined && tax_classes !== null) {
      if (
        !Array.isArray(tax_classes) ||
        tax_classes.some(
          (tc) =>
            !tc ||
            typeof tc !== 'object' ||
            typeof (tc as { code?: unknown }).code !== 'string' ||
            !(tc as { code: string }).code.trim() ||
            typeof (tc as { rate_bps?: unknown }).rate_bps !== 'number' ||
            !Number.isFinite((tc as { rate_bps: number }).rate_bps) ||
            (tc as { rate_bps: number }).rate_bps < 0 ||
            (tc as { rate_bps: number }).rate_bps > 10000
        )
      ) {
        throw new HttpException(
          { code: 'INVALID_TAX_CLASSES', message: 'tax_classes must be an array of { code, rate_bps (0..10000) }' },
          400
        );
      }
    }
    // loy-02: per-tenant loyalty economics (rates, enabled, expiry). Replaces
    // the whole stored object; parseLoyaltyConfig fills missing keys with
    // defaults, so clients must send the complete desired config.
    let cleanLoyaltyConfig: LoyaltyConfig | null = null;
    if (loyalty_config !== undefined && loyalty_config !== null) {
      try {
        cleanLoyaltyConfig = parseLoyaltyConfig(loyalty_config);
      } catch (err) {
        throw new HttpException(
          { code: 'INVALID_LOYALTY_CONFIG', message: err instanceof Error ? err.message : 'invalid loyalty_config' },
          400
        );
      }
    }
    if (!this.dataSource) {
      const shop = this.fallbackShops.find((s) => s.tenantId === tenantId);
      if (!shop) throw new HttpException('SHOP_NOT_FOUND', 404);
      if (typeof name === 'string' && name.trim()) shop.name = name.trim();
      if (typeof settingsPatch.city === 'string') shop.city = settingsPatch.city;
      return {
        id: shop.id,
        slug: shop.slug,
        name: shop.name,
        status: shop.status,
        settings: { city: shop.city, ...settingsPatch },
        tax_classes: tax_classes ?? [],
        invoice_prefix: cleanInvoicePrefix ?? 'INV',
        // loy-02: validated but not persisted — the no-DB fallback only
        // persists name/city today.
        loyalty_config: cleanLoyaltyConfig ?? DEFAULT_LOYALTY_CONFIG
      };
    }
    const rows: { shop: Record<string, unknown> }[] = await this.dataSource.query(
      'SELECT update_shop_settings($1::uuid, $2, $3::jsonb, $4::jsonb, $5, $6::jsonb) AS shop',
      [
        tenantId,
        typeof name === 'string' ? name.trim() : null,
        JSON.stringify(settingsPatch),
        tax_classes !== undefined ? JSON.stringify(tax_classes) : null,
        cleanInvoicePrefix,
        cleanLoyaltyConfig ? JSON.stringify(cleanLoyaltyConfig) : null
      ]
    );
    if (!rows[0]?.shop) throw new HttpException('SHOP_NOT_FOUND', 404);
    return { ...rows[0].shop, loyalty_config: parseLoyaltyConfig(rows[0].shop.loyalty_config) };
  }

async getOnboarding(tenantId: string): Promise<OnboardingSummary> {
    const shop = await this.getShopSettings(tenantId);
    const settings = (shop.settings ?? {}) as Record<string, unknown>;
    const [zones, products] = await Promise.all([
      this.shipping.listZones(tenantId, true),
      // Existence probe: one page of one product, any status.
      this.catalog.listProducts(tenantId, { page: 1, pageSize: 1 })
    ]);
    return buildOnboardingSummary({
      city: settings.city,
      phone: settings.phone,
      taxClasses: shop.tax_classes,
      activeZoneCount: zones.length,
      productCount: products.data.length
    });
  }

async getPlatformSettingValue(key: string): Promise<string> {
    if (!this.dataSource) return platformSettingDefault(key) ?? '';
    try {
      const rows: { value: string }[] = await this.dataSource.query(
        'SELECT value FROM platform_settings WHERE key = $1 LIMIT 1',
        [key]
      );
      return resolvePlatformSettingValue(key, rows?.[0]?.value);
    } catch {
      return platformSettingDefault(key) ?? '';
    }
  }

async listPlatformSettings(): Promise<PlatformSettingRow[]> {
    const stored = new Map<string, string>();
    if (this.dataSource) {
      const rows: { key: string; value: string }[] = await this.dataSource.query(
        'SELECT key, value FROM platform_settings ORDER BY key ASC'
      );
      for (const r of rows) stored.set(r.key, String(r.value));
    }
    const out: PlatformSettingRow[] = [];
    for (const [key, def] of Object.entries(PLATFORM_SETTINGS_SCHEMA)) {
      const isSet = stored.has(key);
      const raw = isSet ? (stored.get(key) as string) : def.default;
      const row: PlatformSettingRow = {
        key,
        set: isSet,
        preview: maskSecretValue(raw),
        type: def.type,
        reserved: def.reserved === true,
        source: 'schema',
        doc: def.doc
      };
      if (!def.reserved && !def.secret && (def.type === 'boolean' || def.type === 'integer')) {
        row.value = raw;
      }
      out.push(row);
    }
    for (const [key, raw] of stored) {
      if (PLATFORM_SETTINGS_SCHEMA[key]) continue;
      out.push({ key, set: true, preview: maskSecretValue(raw), source: 'legacy', legacy: true });
    }
    return out.sort((a, b) => a.key.localeCompare(b.key));
  }

async setPlatformSetting(
    key: string,
    value: string,
    actor: string
  ): Promise<{ key: string; set: boolean; preview: string }> {
    // adm-19: type/enum/bounds validation and unknown/secret/reserved rejection
    // happen BEFORE the upsert (the DTO only guards the key shape and length).
    const validation = validatePlatformSetting(key, value);
    if (!validation.ok) {
      throw new HttpException({ code: validation.code, message: validation.message }, 400);
    }
    const normalized = validation.value ?? value;
    if (!this.dataSource) {
      return { key, set: true, preview: maskSecretValue(normalized) };
    }
    await this.dataSource.query(
      `INSERT INTO platform_settings (key, value, updated_by, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (key) DO UPDATE
         SET value = EXCLUDED.value,
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
      [key, normalized, resolveAdminActorId(actor)]
    );
    return { key, set: true, preview: maskSecretValue(normalized) };
  }
}
