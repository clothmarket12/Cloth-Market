import { Controller, Get, Inject, Optional, Query } from '@nestjs/common';
import { DataSource } from 'typeorm';

// Public cross-shop discovery (FR-MKT-001..003). Reads go through
// SECURITY DEFINER functions (migration 008 / 014 / 027) so the application role keeps
// full row-level security while the public projection spans tenants.
@Controller('marketplace')
export class MarketplaceController {
  constructor(@Optional() @Inject(DataSource) private readonly dataSource?: DataSource) {}

  @Get('search')
  async search(
    @Query('q') q?: string,
    @Query('city') city?: string,
    @Query('page') page?: string,
    @Query('page_size') pageSize?: string
  ) {
    if (!this.dataSource?.isInitialized) return [];
    const qq = q ?? '';
    const limit = Math.min(Math.max(Number(pageSize) || 40, 1), 100);
    const p = Math.max(Number(page) || 1, 1);
    const offset = (p - 1) * limit;
    try {
      return await this.dataSource.query(
        'SELECT * FROM marketplace_search($1, $2, $3, $4)',
        [qq, limit, city || null, offset]
      );
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code !== '42883') throw err;
      if (city) {
        try {
          return await this.dataSource.query('SELECT * FROM marketplace_search($1, $2, $3)', [qq, limit, city]);
        } catch (err2) {
          if ((err2 as { code?: string }).code !== '42883') throw err2;
        }
      }
      const rows = await this.dataSource.query('SELECT * FROM marketplace_search($1, $2)', [qq, limit]);
      return city ? rows.filter((r: { city: string | null }) => r.city === city) : rows;
    }
  }

  @Get('shops')
  async shops() {
    if (!this.dataSource?.isInitialized) return [];
    return this.dataSource.query('SELECT * FROM marketplace_shops()');
  }
}
