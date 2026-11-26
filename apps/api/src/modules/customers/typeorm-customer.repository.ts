import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { normalizePhone } from '@clothmarket/shared';
import { withTx } from '../../database/tx-context';
import { CustomerEntity } from './entities/customer.entity';
import { CustomerRecord, CustomerRepository, CustomerUpsert } from './customer.repository';

@Injectable()
export class TypeOrmCustomerRepository extends CustomerRepository {
  constructor(private readonly dataSource: DataSource) {
    super();
  }

  private async scope(em: import('typeorm').EntityManager, tenantId: string): Promise<void> {
    await em.query('SELECT set_config($1, $2, true)', ['app.tenant_id', tenantId]);
  }

  private toRecord(c: CustomerEntity): CustomerRecord {
    return {
      id: c.id,
      tenantId: c.tenantId,
      name: c.name,
      phone: c.phone,
      email: c.email ?? undefined,
      addresses: c.addresses ?? [],
      notes: c.notes ?? undefined,
      totalOrders: c.totalOrders,
      totalSpentPaisa: c.totalSpentPaisa,
      lastOrderAt: c.lastOrderAt ? c.lastOrderAt.toISOString() : undefined,
      createdAt: c.createdAt.toISOString()
    };
  }

  // Raw rows from em.query() use snake_case column names and pg returns
  // bigint as string — map them back to the repository's record shape
  // (equivalent to toRecord(), which only sees hydrated entities).
  private rowToRecord(row: {
    id: string;
    tenant_id: string;
    name: string;
    phone: string;
    email: string | null;
    addresses: string[];
    notes: string | null;
    total_orders: number;
    total_spent_paisa: string | number | null;
    last_order_at: Date | string | null;
    created_at: Date | string;
  }): CustomerRecord {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      name: row.name,
      phone: row.phone,
      email: row.email ?? undefined,
      addresses: row.addresses ?? [],
      notes: row.notes ?? undefined,
      totalOrders: Number(row.total_orders),
      totalSpentPaisa: Number(row.total_spent_paisa ?? 0),
      lastOrderAt: row.last_order_at ? new Date(row.last_order_at).toISOString() : undefined,
      createdAt: new Date(row.created_at).toISOString()
    };
  }

  // DB-004: rows written before normalization may hold a variant spelling of
  // the same number ('+92300…' vs '0300…'). Point them at the canonical form
  // first so the ON CONFLICT (tenant_id, phone) target in upsertByPhone /
  // updateAddresses sees them (same match predicate the old find queries
  // used). The NOT EXISTS guard keeps this safe when a canonical twin
  // already exists: pre-existing duplicate rows are left for the
  // /customers/merge flow and never crashed on.
  private async normalizePhoneVariant(
    em: import('typeorm').EntityManager,
    tenantId: string,
    phone: string,
    rawPhone: string
  ): Promise<void> {
    await em.query(
      `UPDATE customers
          SET phone = $1
        WHERE tenant_id = $2
          AND phone <> $1
          AND (normalize_pk_phone(phone) = $1 OR phone = $3)
          AND NOT EXISTS (
                SELECT 1 FROM customers c2
                 WHERE c2.tenant_id = $2 AND c2.phone = $1)`,
      [phone, tenantId, rawPhone]
    );
  }

  async listCustomers(
    tenantId: string,
    q?: string,
    page?: number,
    pageSize?: number
  ): Promise<{ data: CustomerRecord[]; total: number }> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rawSize = Number(pageSize);
      const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
      const rawPage = Number(page);
      const p = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);

      const countQb = em.getRepository(CustomerEntity).createQueryBuilder('c').where('c.tenantId = :tenantId', { tenantId });
      if (q) countQb.andWhere('(c.name ILIKE :q OR c.phone LIKE :q)', { q: '%' + q + '%' });
      const total = await countQb.getCount();

      const qb = em
        .getRepository(CustomerEntity)
        .createQueryBuilder('c')
        .where('c.tenantId = :tenantId', { tenantId })
        .orderBy('c.totalSpentPaisa', 'DESC')
        .skip((p - 1) * size)
        .take(size);
      if (q) qb.andWhere('(c.name ILIKE :q OR c.phone LIKE :q)', { q: '%' + q + '%' });
      const rows = await qb.getMany();
      return { data: rows.map((c) => this.toRecord(c)), total };
    });
  }

  async findCustomer(tenantId: string, id: string): Promise<CustomerRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const c = await em.getRepository(CustomerEntity).findOne({ where: { id, tenantId } });
      return c ? this.toRecord(c) : undefined;
    });
  }

  async findByPhone(tenantId: string, rawPhone: string): Promise<CustomerRecord | undefined> {
    const phone = normalizePhone(rawPhone);
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const c = await em
        .getRepository(CustomerEntity)
        .createQueryBuilder('c')
        .where('c.tenantId = :tenantId', { tenantId })
        .andWhere('(c.phone = :phone OR c.phone = :rawPhone OR normalize_pk_phone(c.phone) = :phone)', {
          phone,
          rawPhone
        })
        .getOne();
      return c ? this.toRecord(c) : undefined;
    });
  }

  // DB-004: atomic upsert. The schema enforces UNIQUE (tenant_id, phone)
  // (001_initial_schema.sql), so the old find-then-save create path raced:
  // two concurrent checkouts for a brand-new phone both miss the SELECT and
  // the second INSERT aborts the whole checkout transaction with 23505.
  // A single INSERT .. ON CONFLICT (tenant_id, phone) DO UPDATE makes the
  // create-or-merge decision atomically.
  async upsertByPhone(tenantId: string, input: CustomerUpsert): Promise<CustomerRecord> {
    const phone = normalizePhone(input.phone);
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // Legacy rows may store a different spelling of the same number; move
      // them onto the canonical form so the conflict target below sees them.
      await this.normalizePhoneVariant(em, tenantId, phone, input.phone);
      const rows: any[] = await em.query(
        `INSERT INTO customers
              (id, tenant_id, user_id, name, phone, email, addresses, notes,
               total_orders, total_spent_paisa, last_order_at, created_at, updated_at)
         VALUES ($1, $2, NULL, COALESCE(NULLIF($3, ''), $4), $4, NULL,
                 COALESCE($5::jsonb, '[]'::jsonb), NULL, 0, 0, NULL, now(), now())
         ON CONFLICT (tenant_id, phone) DO UPDATE SET
           name = CASE WHEN $3 IS NOT NULL AND $3 <> '' THEN $3 ELSE customers.name END,
           addresses = CASE
             WHEN $5::jsonb IS NULL OR customers.addresses @> $5::jsonb THEN customers.addresses
             ELSE customers.addresses || $5::jsonb
           END,
           updated_at = now()
         RETURNING *`,
        [randomUUID(), tenantId, input.name ?? null, phone, input.address ? JSON.stringify([input.address]) : null]
      );
      return this.rowToRecord(rows[0]);
    });
  }

  // FR-STF-006: replace the customer's saved addresses (address book).
  // DB-004: same atomic upsert as upsertByPhone — a customer can OTP in
  // before ever ordering, so this path may create the row and used to race
  // the same UNIQUE (tenant_id, phone) constraint.
  async updateAddresses(tenantId: string, rawPhone: string, addresses: string[]): Promise<CustomerRecord | undefined> {
    const phone = normalizePhone(rawPhone);
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await this.normalizePhoneVariant(em, tenantId, phone, rawPhone);
      const rows: any[] = await em.query(
        `INSERT INTO customers
              (id, tenant_id, user_id, name, phone, email, addresses, notes,
               total_orders, total_spent_paisa, last_order_at, created_at, updated_at)
         VALUES ($1, $2, NULL, $3, $4, NULL, COALESCE($5::jsonb, '[]'::jsonb), NULL, 0, 0, NULL, now(), now())
         ON CONFLICT (tenant_id, phone) DO UPDATE SET
           addresses = COALESCE($5::jsonb, customers.addresses),
           updated_at = now()
         RETURNING *`,
        [randomUUID(), tenantId, phone, phone, JSON.stringify(addresses)]
      );
      return this.rowToRecord(rows[0]);
    });
  }

  async touchOnOrder(tenantId: string, rawPhone: string, totalPaisa: number): Promise<void> {
    const phone = normalizePhone(rawPhone);
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query(
        'UPDATE customers SET total_orders = total_orders + 1, total_spent_paisa = total_spent_paisa + $1, last_order_at = now(), updated_at = now() WHERE tenant_id = $2 AND (phone = $3 OR phone = $4 OR normalize_pk_phone(phone) = $3)',
        [Math.max(0, totalPaisa), tenantId, phone, rawPhone]
      );
    });
  }

  // F-017: Increment customer total_spent_paisa when COD payment is collected at delivery without double-counting total_orders.
  async addSpendOnCollection(tenantId: string, rawPhone: string, amountPaisa: number): Promise<void> {
    if (amountPaisa <= 0) return;
    const phone = normalizePhone(rawPhone);
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query(
        'UPDATE customers SET total_spent_paisa = total_spent_paisa + $1, updated_at = now() WHERE tenant_id = $2 AND (phone = $3 OR phone = $4 OR normalize_pk_phone(phone) = $3)',
        [amountPaisa, tenantId, phone, rawPhone]
      );
    });
  }

  // P4-H03: Reverse customer spend and (on full cancellation/void/return) order count.
  async reverseOnRefund(
    tenantId: string,
    rawPhone: string,
    refundPaisa: number,
    decrementOrderCount = false
  ): Promise<void> {
    const phone = normalizePhone(rawPhone);
    const orderDelta = decrementOrderCount ? 1 : 0;
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query(
        `UPDATE customers
            SET total_orders = GREATEST(0, total_orders - $1),
                total_spent_paisa = GREATEST(0, total_spent_paisa - $2),
                updated_at = now()
          WHERE tenant_id = $3
            AND (phone = $4 OR phone = $5 OR normalize_pk_phone(phone) = $4)`,
        [orderDelta, Math.max(0, refundPaisa), tenantId, phone, rawPhone]
      );
    });
  }

  async merge(tenantId: string, keepId: string, mergeId: string): Promise<CustomerRecord> {
    if (keepId === mergeId) throw new Error('SELF_MERGE');
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // F-062: Lock both customer rows in deterministic UUID order to prevent concurrent merge races.
      await em.query(
        'SELECT id FROM customers WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE',
        [tenantId, [keepId, mergeId]]
      );
      const repo = em.getRepository(CustomerEntity);
      const keep = await repo.findOne({ where: { id: keepId, tenantId } });
      const merge = await repo.findOne({ where: { id: mergeId, tenantId } });
      if (!keep || !merge) throw new Error('CUSTOMER_NOT_FOUND');
      const addresses = [...(keep.addresses ?? [])];
      for (const a of merge.addresses ?? []) if (!addresses.includes(a)) addresses.push(a);
      // P4-M02: Update both customer_id and customer_snapshot->>'phone' (including normalized phone variants)
      // so /storefront/me and public order lookup reflect merged orders immediately.
      await em.query(
        `UPDATE orders
            SET customer_id = $1,
                customer_snapshot = jsonb_set(COALESCE(customer_snapshot, '{}'::jsonb), '{phone}', to_jsonb($4::text), true),
                updated_at = now()
          WHERE tenant_id = $2
            AND (customer_id = $3 OR customer_snapshot->>'phone' = $5 OR normalize_pk_phone(customer_snapshot->>'phone') = normalize_pk_phone($5))`,
        [keepId, tenantId, mergeId, keep.phone, merge.phone]
      );
      await em.query(
        'UPDATE loyalty_ledger SET customer_phone = $1 WHERE tenant_id = $2 AND (customer_phone = $3 OR normalize_pk_phone(customer_phone) = normalize_pk_phone($3))',
        [keep.phone, tenantId, merge.phone]
      );
      // F-062: Recompute chronological running balance_after across the merged loyalty ledger.
      await em.query(
        `WITH ordered AS (
           SELECT id,
                  SUM(delta) OVER (ORDER BY created_at ASC, id ASC) AS running_balance
             FROM loyalty_ledger
            WHERE tenant_id = $1
              AND (customer_phone = $2 OR normalize_pk_phone(customer_phone) = normalize_pk_phone($2))
         )
         UPDATE loyalty_ledger l
            SET balance_after = o.running_balance
           FROM ordered o
          WHERE l.id = o.id`,
        [tenantId, keep.phone]
      );
      await em.query(
        'UPDATE return_requests SET customer_phone = $1 WHERE tenant_id = $2 AND (customer_phone = $3 OR normalize_pk_phone(customer_phone) = normalize_pk_phone($3))',
        [keep.phone, tenantId, merge.phone]
      );
      await em.query(
        'UPDATE pos_carts SET customer_phone = $1 WHERE tenant_id = $2 AND (customer_phone = $3 OR normalize_pk_phone(customer_phone) = normalize_pk_phone($3))',
        [keep.phone, tenantId, merge.phone]
      );
      await repo.update(
        { id: keepId },
        {
          addresses,
          notes: (keep.notes ? keep.notes + ' · ' : '') + 'merged from ' + merge.phone,
          totalOrders: keep.totalOrders + merge.totalOrders,
          totalSpentPaisa: keep.totalSpentPaisa + merge.totalSpentPaisa,
          updatedAt: new Date()
        }
      );
      await repo.delete({ id: mergeId, tenantId });
      const saved = await repo.findOne({ where: { id: keepId } });
      return this.toRecord(saved!);
    });
  }
}
