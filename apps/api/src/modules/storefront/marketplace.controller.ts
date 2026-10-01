import { Controller, Get, Query } from '@nestjs/common';
import { DataSource } from 'typeorm';

// Public cross-shop discovery (FR-MKT-001..003). Reads go through
// SECURITY DEFINER functions (migration 008) so the application role keeps
// full row-level security while the public projection spans tenants.
@Controller('marketplace')
export class MarketplaceController {
  constructor(private readonly dataSource: DataSource) {}

  @Get('search')
  async search(@Query('q') q?: string, @Query('city') city?: string) {
    const qq = q ?? '';
    if (city) {
      // M-14: once migration 014 is applied, the city filter runs inside SQL.
      try {
        return await this.dataSource.query(
          'SELECT * FROM marketplace_search($1, 40, $2)',
          [qq, city],
        );
      } catch (err) {
        // 014 not applied yet: fall back to the 2-arg function + JS filter.
        const code = (err as { code?: string }).code;
        if (code !== '42883') throw err;
        const rows = await this.dataSource.query('SELECT * FROM marketplace_search($1, 40)', [qq]);
        return rows.filter((r: { city: string | null }) => r.city === city);
      }
    }
    return this.dataSource.query('SELECT * FROM marketplace_search($1, 40)', [qq]);
  }

  @Get('shops')
  async shops() {
    return this.dataSource.query('SELECT * FROM marketplace_shops()');
  }
}
