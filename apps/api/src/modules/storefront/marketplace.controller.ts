import { Controller, Get, Header, Inject, Optional, Query } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { MarketplaceSearchQueryDto } from './dto/storefront.dto';

// Public cross-shop discovery (FR-MKT-001..003). Reads go through
// SECURITY DEFINER functions (migration 008 / 014 / 027 / 060) so the application role keeps
// full row-level security while the public projection spans tenants.

// PERF-010 (4.10): the shops projection is now an O(#shops) scan, so the
// API-side TTL is a thin backstop behind the CDN header. Disabled in
// dev/test so e2e count assertions stay deterministic (mirrors
// RateLimitMiddleware's isDevOrTest pattern).
const SHOPS_CACHE_TTL_MS =
  process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test' ? 0 : 60_000;

type ShopRow = { slug: string; shop_name: string; city: string | null; product_count: string };

// SYS4-WEB-001: marketplace_search() (migration 060) declares price_paisa
// bigint, which node-postgres returns as a STRING. Coerce it to a Number so
// the storefront's strict formatPaisa guard (Number.isFinite) renders the
// real price instead of collapsing every result to 'Rs 0.00'. Matches the
// catalog repository pattern (typeorm-catalog.repository.ts: Number(r.price_paisa)).
type SearchRow = {
  product_id: string;
  product_name: string;
  sku: string;
  price_paisa: string | number;
  shop_slug: string;
  shop_name: string;
  city: string | null;
  image: string | null;
};

const coercePaisa = (rows: SearchRow[]): SearchRow[] =>
  rows.map((r) => ({ ...r, price_paisa: Number(r.price_paisa) }));

@Controller('marketplace')
export class MarketplaceController {
  constructor(@Optional() @Inject(DataSource) private readonly dataSource?: DataSource) {}

  private shopsCache?: { rows: ShopRow[]; at: number };

  // PERF-009 (4.9) + PERF-022 (4.16): keyset pagination (before/before_id)
  // and a server-side price cap (max_price). One 6-arg SECURITY DEFINER
  // overload from migration 060; on a pre-060 DB the legacy 4-arg first
  // page answers with the cap applied in JS (transient until deploy settles).
  @Get('search')
  async search(@Query() query: MarketplaceSearchQueryDto) {
    if (!this.dataSource?.isInitialized) return [];
    const qq = query.q ?? '';
    const city = query.city;
    const limit = Math.min(Math.max(query.page_size || 40, 1), 100);
    const maxPrice = query.max_price !== undefined ? Number(query.max_price) : null;
    try {
      const rows = (await this.dataSource.query(
        'SELECT * FROM marketplace_search($1, $2, $3, $4, $5, $6)',
        [qq, limit, city || null, maxPrice, query.before || null, query.before_id || null]
      )) as SearchRow[];
      return coercePaisa(rows);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code !== '42883') throw err;
      // Rolling-deploy window only (DB pre-060): legacy first page. The
      // city filter runs in SQL; the price cap falls back to JS.
      const rows = (await this.dataSource.query(
        'SELECT * FROM marketplace_search($1, $2, $3, $4)',
        [qq, limit, city || null, 0]
      )) as SearchRow[];
      return coercePaisa(
        rows.filter(
          (r) => (!city || r.city === city) && (maxPrice === null || Number(r.price_paisa) <= maxPrice)
        )
      );
    }
  }

  // PERF-010 (4.10): tenant.product_count is trigger-maintained (migration
  // 062), so this is a plain scan; the CDN header + API TTL make the
  // homepage/sitemap reads cheap.
  @Get('shops')
  @Header('Cache-Control', 'public, max-age=60')
  async shops(): Promise<ShopRow[]> {
    if (!this.dataSource?.isInitialized) return [];
    const now = Date.now();
    if (this.shopsCache && now - this.shopsCache.at < SHOPS_CACHE_TTL_MS) return this.shopsCache.rows;
    const rows = (await this.dataSource.query('SELECT * FROM marketplace_shops()')) as ShopRow[];
    this.shopsCache = { rows, at: now };
    return rows;
  }
}
