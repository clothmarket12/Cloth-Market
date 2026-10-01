import { Injectable } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { withTx } from '../../database/tx-context';

export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  active: boolean;
  lastUsedAt?: string;
  createdAt: string;
}

// Public API credentials (FR-API-001): only the key hash is stored; the plain
// key is returned once at creation.
@Injectable()
export class ApiKeysService {
  constructor(private readonly dataSource: DataSource) {}

  async create(tenantId: string, name: string): Promise<ApiKeyRecord & { api_key: string }> {
    const plain = 'cm_' + randomBytes(24).toString('hex');
    const id = randomUUID();
    await withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      await em.query(
        'INSERT INTO api_keys (id, tenant_id, name, key_hash) VALUES ($1, $2, $3, $4)',
        [id, tenantId, name, hashApiKey(plain)]
      );
    });
    return { id, name, active: true, createdAt: new Date().toISOString(), api_key: plain };
  }

  async list(tenantId: string): Promise<ApiKeyRecord[]> {
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const rows: { id: string; name: string; active: boolean; last_used_at: Date | null; created_at: Date }[] =
        await em.query('SELECT id, name, active, last_used_at, created_at FROM api_keys WHERE tenant_id = $1 ORDER BY created_at DESC', [tenantId]);
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        active: r.active,
        lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : undefined,
        createdAt: new Date(r.created_at).toISOString()
      }));
    });
  }

  async deactivate(tenantId: string, id: string): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      await em.query('UPDATE api_keys SET active = false WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
    });
  }
}
