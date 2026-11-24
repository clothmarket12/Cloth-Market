import { Inject, Injectable, Optional } from '@nestjs/common';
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
  scopes: string[];
  lastUsedAt?: string;
  createdAt: string;
}

const DEFAULT_SCOPES = ['products:read', 'orders:read'];

// Public API credentials (FR-API-001): only the key hash is stored; the plain
// key is returned once at creation.
@Injectable()
export class ApiKeysService {
  private readonly memoryKeys = new Map<string, (ApiKeyRecord & { tenantId: string; keyHash: string })[]>();

  constructor(@Optional() @Inject(DataSource) private readonly dataSource?: DataSource) {}

  async create(tenantId: string, name: string, scopes?: string[]): Promise<ApiKeyRecord & { api_key: string }> {
    const plain = 'cm_' + randomBytes(24).toString('hex');
    const id = randomUUID();
    const effectiveScopes =
      Array.isArray(scopes) && scopes.length > 0 ? scopes : DEFAULT_SCOPES;
    const nowIso = new Date().toISOString();
    if (!this.dataSource?.isInitialized) {
      const list = this.memoryKeys.get(tenantId) ?? [];
      list.unshift({
        id,
        tenantId,
        name,
        active: true,
        scopes: effectiveScopes,
        keyHash: hashApiKey(plain),
        createdAt: nowIso
      });
      this.memoryKeys.set(tenantId, list);
      return { id, name, active: true, scopes: effectiveScopes, createdAt: nowIso, api_key: plain };
    }
    await withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      await em.query(
        'INSERT INTO api_keys (id, tenant_id, name, key_hash, scopes) VALUES ($1, $2, $3, $4, $5::text[])',
        [id, tenantId, name, hashApiKey(plain), effectiveScopes]
      );
    });
    return { id, name, active: true, scopes: effectiveScopes, createdAt: nowIso, api_key: plain };
  }

  async list(tenantId: string): Promise<ApiKeyRecord[]> {
    if (!this.dataSource?.isInitialized) {
      return (this.memoryKeys.get(tenantId) ?? []).map(({ tenantId: _t, keyHash: _h, ...rec }) => rec);
    }
    return withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      const rows: {
        id: string;
        name: string;
        active: boolean;
        scopes?: string[] | null;
        last_used_at: Date | null;
        created_at: Date;
      }[] = await em.query(
        'SELECT id, name, active, scopes, last_used_at, created_at FROM api_keys WHERE tenant_id = $1 ORDER BY created_at DESC',
        [tenantId]
      );
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        active: r.active,
        scopes: Array.isArray(r.scopes) ? r.scopes : DEFAULT_SCOPES,
        lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : undefined,
        createdAt: new Date(r.created_at).toISOString()
      }));
    });
  }

  async deactivate(tenantId: string, id: string): Promise<void> {
    if (!this.dataSource?.isInitialized) {
      const list = this.memoryKeys.get(tenantId) ?? [];
      const found = list.find((k) => k.id === id);
      if (found) found.active = false;
      return;
    }
    await withTx(this.dataSource, async (em) => {
      await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
      await em.query('UPDATE api_keys SET active = false WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
    });
  }
}
