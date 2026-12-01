import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { normalizePhone } from '@clothmarket/shared';
import { withRead, withTx } from '../../database/tx-context';
import { CustomerEntity } from './entities/customer.entity';
import {
  CustomerCreateInput,
  CustomerDetailRecord,
  CustomerRecord,
  CustomerRepository,
  CustomerUpdateInput,
  CustomerUpsert
} from './customer.repository';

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
      city: c.city ?? undefined,
      addresses: c.addresses ?? [],
      notes: c.notes ?? undefined,
      totalOrders: c.totalOrders,
      totalSpentPaisa: c.totalSpentPaisa,
      lastOrderAt: c.lastOrderAt ? c.lastOrderAt.toISOString() : undefined,
      createdAt: c.createdAt.toISOString(),
      archivedAt: c.archivedAt ? c.archivedAt.toISOString() : undefined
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
    city: string | null;
    addresses: string[];
    notes: string | null;
    total_orders: number;
    total_spent_paisa: string | number | null;
    last_order_at: Date | string | null;
    created_at: Date | string;
    archived_at: Date | string | null;
  }): CustomerRecord {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      name: row.name,
      phone: row.phone,
      email: row.email ?? undefined,
      city: row.city ?? undefined,
      addresses: row.addresses ?? [],
      notes: row.notes ?? undefined,
      totalOrders: Number(row.total_orders),
      totalSpentPaisa: Number(row.total_spent_paisa ?? 0),
      lastOrderAt: row.last_order_at ? new Date(row.last_order_at).toISOString() : undefined,
      createdAt: new Date(row.created_at).toISOString(),
      archivedAt: row.archived_at ? new Date(row.archived_at).toISOString() : undefined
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
    // SYS-DB-003: a single UPDATE whose WHERE matched every variant row
    // rewrote them all to the same canonical phone and tripped UNIQUE
    // (tenant_id, phone) with 23505 mid-transaction. Move exactly ONE row
    // (oldest first) — migration 077 adds the normalized uniqueness the
    // /customers/merge flow then no longer needs to repair.
    await em.query(
      `WITH target AS (
         SELECT id
           FROM customers
          WHERE tenant_id = $2
            AND phone <> $1
            AND (normalize_pk_phone(phone) = $1 OR phone = $3)
            AND NOT EXISTS (
                  SELECT 1 FROM customers c2
                   WHERE c2.tenant_id = $2 AND c2.phone = $1)
          ORDER BY created_at ASC, id ASC
          LIMIT 1
       )
       UPDATE customers c
          SET phone = $1, updated_at = now()
         FROM target
        WHERE c.id = target.id`,
      [phone, tenantId, rawPhone]
    );
  }

  async listCustomers(
    tenantId: string,
    q?: string,
    page?: number,
    pageSize?: number,
    includeArchived = false
  ): Promise<{ data: CustomerRecord[]; total: number }> {
    // PERF-004: read-only list path uses withRead (autocommit, no tx slot).
    return withRead(this.dataSource, tenantId, async (em) => {
      const rawSize = Number(pageSize);
      const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
      const rawPage = Number(page);
      const p = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);

      const countQb = em.getRepository(CustomerEntity).createQueryBuilder('c').where('c.tenantId = :tenantId', { tenantId });
      if (q) countQb.andWhere('(c.name ILIKE :q OR c.phone LIKE :q)', { q: '%' + q + '%' });
      // cus-01: archived rows are excluded by default (archived=1 escape hatch).
      if (!includeArchived) countQb.andWhere('c.archivedAt IS NULL');
      const total = await countQb.getCount();

      const qb = em
        .getRepository(CustomerEntity)
        .createQueryBuilder('c')
        .where('c.tenantId = :tenantId', { tenantId })
        // SYS2-PERF-004: deterministic tiebreaker for OFFSET pagination.
        // Migration 078 indexes (tenant_id, total_spent_paisa DESC, id); the
        // query must request the same order for page boundaries to be stable
        // when customers share a totalSpentPaisa (common at 0 spend).
        .orderBy('c.totalSpentPaisa', 'DESC')
        .addOrderBy('c.id', 'ASC')
        .skip((p - 1) * size)
        .take(size);
      if (q) qb.andWhere('(c.name ILIKE :q OR c.phone LIKE :q)', { q: '%' + q + '%' });
      if (!includeArchived) qb.andWhere('c.archivedAt IS NULL');
      const rows = await qb.getMany();
      return { data: rows.map((c) => this.toRecord(c)), total };
    });
  }

  async findCustomer(tenantId: string, id: string): Promise<CustomerRecord | undefined> {
    // PERF-004: read-only lookup uses withRead (autocommit, no tx slot).
    return withRead(this.dataSource, tenantId, async (em) => {
      const c = await em.getRepository(CustomerEntity).findOne({ where: { id, tenantId } });
      return c ? this.toRecord(c) : undefined;
    });
  }

  async findByPhone(tenantId: string, rawPhone: string): Promise<CustomerRecord | undefined> {
    const phone = normalizePhone(rawPhone);
    // PERF-004: read-only lookup uses withRead (autocommit, no tx slot).
    return withRead(this.dataSource, tenantId, async (em) => {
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
  //
  // SYS2-DB-004: customers carry TWO uniqueness guards — 001's
  // (tenant_id, phone) and 077's (tenant_id, normalize_pk_phone(phone)).
  // Under a concurrent first-time upsert the speculative insertion can be
  // arbitrated against the NON-target index while the winner's row is still
  // uncommitted, surfacing 23505 even though ON CONFLICT targets the other
  // index. Retry the WHOLE transaction once: 23505 aborts the tx, and by
  // then the winner has committed, so the DO UPDATE path converges on the
  // single row.
  private async retryOnceOn23505<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code !== '23505') throw err;
      return await fn();
    }
  }

  async upsertByPhone(tenantId: string, input: CustomerUpsert): Promise<CustomerRecord> {
    const phone = normalizePhone(input.phone);
    return this.retryOnceOn23505(() => withTx(this.dataSource, async (em) => {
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
         ON CONFLICT (tenant_id, (normalize_pk_phone(phone))) DO UPDATE SET
           name = CASE WHEN $3 IS NOT NULL AND $3 <> '' THEN $3 ELSE customers.name END,
           addresses = CASE
             WHEN $5::jsonb IS NULL OR customers.addresses @> $5::jsonb THEN customers.addresses
             ELSE customers.addresses || $5::jsonb
           END,
           archived_at = NULL,
           updated_at = now()
         RETURNING *`,
        [randomUUID(), tenantId, input.name ?? null, phone, input.address ? JSON.stringify([input.address]) : null]
      );
      return this.rowToRecord(rows[0]);
    }));
  }

  // FR-STF-006: replace the customer's saved addresses (address book).
  // DB-004: same atomic upsert as upsertByPhone — a customer can OTP in
  // before ever ordering, so this path may create the row and used to race
  // the same UNIQUE (tenant_id, phone) constraint.
  async updateAddresses(tenantId: string, rawPhone: string, addresses: string[]): Promise<CustomerRecord | undefined> {
    const phone = normalizePhone(rawPhone);
    return this.retryOnceOn23505(() => withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await this.normalizePhoneVariant(em, tenantId, phone, rawPhone);
      const rows: any[] = await em.query(
        `INSERT INTO customers
              (id, tenant_id, user_id, name, phone, email, addresses, notes,
               total_orders, total_spent_paisa, last_order_at, created_at, updated_at)
         VALUES ($1, $2, NULL, $3, $4, NULL, COALESCE($5::jsonb, '[]'::jsonb), NULL, 0, 0, NULL, now(), now())
         ON CONFLICT (tenant_id, (normalize_pk_phone(phone))) DO UPDATE SET
           addresses = COALESCE($5::jsonb, customers.addresses),
           archived_at = NULL,
           updated_at = now()
         RETURNING *`,
        [randomUUID(), tenantId, phone, phone, JSON.stringify(addresses)]
      );
      return this.rowToRecord(rows[0]);
    }));
  }

  // cus-01: explicit create (FR-CRM-003). Duplicate phone is a 409 — a
  // duplicate must go through /customers/merge, or the row gets re-activated
  // by real activity (checkout/POS attach clears archived_at).
  async createCustomer(tenantId: string, input: CustomerCreateInput): Promise<CustomerRecord> {
    const phone = normalizePhone(input.phone);
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await this.normalizePhoneVariant(em, tenantId, phone, input.phone);
      const rows: any[] = await em.query(
        `INSERT INTO customers
              (id, tenant_id, user_id, name, phone, email, addresses, notes, city,
               total_orders, total_spent_paisa, last_order_at, created_at, updated_at)
         VALUES ($1, $2, NULL, COALESCE(NULLIF($3, ''), $4), $4, NULLIF($5, ''), COALESCE($6::jsonb, '[]'::jsonb),
                 NULLIF($7, ''), NULLIF($8, ''), 0, 0, NULL, now(), now())
         ON CONFLICT DO NOTHING
         RETURNING *`,
        [randomUUID(), tenantId, input.name ?? null, phone, input.email ?? null,
         input.addresses ? JSON.stringify(input.addresses) : null, input.notes ?? null, input.city ?? null]
      );
      if (rows.length === 0) throw new Error('PHONE_EXISTS');
      return this.rowToRecord(rows[0]);
    });
  }

  // cus-01: field-level update. null/'' clears email/city/notes; undefined
  // leaves untouched. name/addresses are NOT NULL columns: null is skipped
  // (the DTO rejects null via @ValidateIf; this is defense-in-depth).
  async updateCustomer(tenantId: string, id: string, patch: CustomerUpdateInput): Promise<CustomerRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(CustomerEntity);
      const existing = await repo.findOne({ where: { id, tenantId } });
      if (!existing) return undefined;
      const update: Partial<CustomerEntity> = { updatedAt: new Date() };
      if (patch.name !== undefined && patch.name !== null) update.name = patch.name;
      if (patch.email !== undefined) update.email = patch.email === null || patch.email === '' ? null : patch.email;
      if (patch.city !== undefined) update.city = patch.city === null || patch.city === '' ? null : patch.city;
      if (patch.addresses !== undefined && patch.addresses !== null) update.addresses = patch.addresses;
      if (patch.notes !== undefined) update.notes = patch.notes === null || patch.notes === '' ? null : patch.notes;
      await repo.update({ id, tenantId }, update);
      const saved = await repo.findOne({ where: { id, tenantId } });
      return saved ? this.toRecord(saved) : undefined;
    });
  }

  // cus-01: soft archive (DELETE endpoint) — keeps orders.customer_id valid.
  // Idempotent: archiving an already-archived row still returns true.
  async archiveCustomer(tenantId: string, id: string): Promise<boolean> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const rows: any[] = await em.query(
        `UPDATE customers
            SET archived_at = COALESCE(archived_at, now()), updated_at = now()
          WHERE tenant_id = $1 AND id = $2
          RETURNING id`,
        [tenantId, id]
      );
      return rows.length > 0;
    });
  }

  // cus-01: FR-CRM-002 detail. Contacts/addresses/notes ride on the row;
  // order history + invoices resolved phone-agnostically like /storefront/me.
  async findCustomerDetail(tenantId: string, id: string): Promise<CustomerDetailRecord | undefined> {
    // PERF-004: bounded read-only detail path uses withRead (autocommit).
    return withRead(this.dataSource, tenantId, async (em) => {
      const c = await em.getRepository(CustomerEntity).findOne({ where: { id, tenantId } });
      if (!c) return undefined;
      const phone = c.phone;
      const orders = await em.query(
        `SELECT o.id::text AS id, o.number, o.status, o.total_paisa, o.cod_flag, o.created_at::text AS created_at
           FROM orders o
          WHERE o.tenant_id = $1
            AND (o.customer_id = $2 OR normalize_pk_phone(o.customer_snapshot->>'phone') = normalize_pk_phone($3))
          ORDER BY o.created_at DESC
          LIMIT 50`,
        [tenantId, id, phone]
      );
      const invoices = await em.query(
        `SELECT i.id::text AS id, i.number, i.type, i.total_paisa, i.voided, i.created_at::text AS created_at,
                o.number AS order_number
           FROM invoices i
           JOIN orders o ON o.id = i.order_id
          WHERE i.tenant_id = $1
            AND (o.customer_id = $2 OR normalize_pk_phone(o.customer_snapshot->>'phone') = normalize_pk_phone($3))
          ORDER BY i.created_at DESC
          LIMIT 50`,
        [tenantId, id, phone]
      );
      return {
        ...this.toRecord(c),
        orders: orders.map((r: any) => ({
          id: r.id, number: r.number, status: r.status,
          totalPaisa: Number(r.total_paisa), codFlag: r.cod_flag, createdAt: r.created_at
        })),
        invoices: invoices.map((r: any) => ({
          id: r.id, number: r.number, type: r.type,
          totalPaisa: Number(r.total_paisa), voided: r.voided,
          createdAt: r.created_at, orderNumber: r.order_number
        }))
      };
    });
  }

  // cus-01: storefront contact capture (FR-CRM-001). Same atomic upsert as
  // updateAddresses (a customer can OTP in before ever ordering); null/''
  // clears a column, undefined leaves it untouched, and any direct activity
  // re-activates an archived row.
  async updateProfile(
    tenantId: string,
    rawPhone: string,
    patch: { email?: string | null; city?: string | null }
  ): Promise<CustomerRecord | undefined> {
    const phone = normalizePhone(rawPhone);
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await this.normalizePhoneVariant(em, tenantId, phone, rawPhone);
      const rows: any[] = await em.query(
        // SYS2-TST-003: $3 (name, text) and $4 (phone, varchar) are separate
        // parameters. Reusing one placeholder for both made PostgreSQL deduce
        // conflicting types ("inconsistent types deduced for parameter $3"),
        // which no gate caught while this repo had a 0% coverage floor.
        `INSERT INTO customers
              (id, tenant_id, user_id, name, phone, email, addresses, notes, city,
               total_orders, total_spent_paisa, last_order_at, created_at, updated_at)
         VALUES ($1, $2, NULL, $3, $4, NULLIF($5, ''), '[]'::jsonb, NULL, NULLIF($6, ''), 0, 0, NULL, now(), now())
         ON CONFLICT (tenant_id, (normalize_pk_phone(phone))) DO UPDATE SET
           email = CASE WHEN $7 THEN NULLIF($5, '') ELSE customers.email END,
           city  = CASE WHEN $8 THEN NULLIF($6, '') ELSE customers.city END,
           archived_at = NULL,
           updated_at = now()
         RETURNING *`,
        [randomUUID(), tenantId, phone, phone, patch.email ?? null, patch.city ?? null,
         patch.email !== undefined, patch.city !== undefined]
      );
      return this.rowToRecord(rows[0]);
    });
  }

  async touchOnOrder(tenantId: string, rawPhone: string, totalPaisa: number): Promise<void> {
    const phone = normalizePhone(rawPhone);
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      // SYS-DB-003: exactly one canonical row — a broad multi-match UPDATE
      // double-counted legacy variant spellings.
      await em.query(
        `WITH target AS (
           SELECT id FROM customers
            WHERE tenant_id = $2 AND (phone = $3 OR phone = $4 OR normalize_pk_phone(phone) = $3)
            ORDER BY (phone = $3) DESC, (phone = $4) DESC, created_at ASC
            LIMIT 1
         )
         UPDATE customers c
            SET total_orders = total_orders + 1,
                total_spent_paisa = total_spent_paisa + $1,
                last_order_at = now(),
                updated_at = now()
           FROM target
          WHERE c.id = target.id`,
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
        `WITH target AS (
           SELECT id FROM customers
            WHERE tenant_id = $2 AND (phone = $3 OR phone = $4 OR normalize_pk_phone(phone) = $3)
            ORDER BY (phone = $3) DESC, (phone = $4) DESC, created_at ASC
            LIMIT 1
         )
         UPDATE customers c
            SET total_spent_paisa = total_spent_paisa + $1, updated_at = now()
           FROM target
          WHERE c.id = target.id`,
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
        `WITH target AS (
           SELECT id FROM customers
            WHERE tenant_id = $3 AND (phone = $4 OR phone = $5 OR normalize_pk_phone(phone) = $4)
            ORDER BY (phone = $4) DESC, (phone = $5) DESC, created_at ASC
            LIMIT 1
         )
         UPDATE customers c
            SET total_orders = GREATEST(0, total_orders - $1),
                total_spent_paisa = GREATEST(0, total_spent_paisa - $2),
                updated_at = now()
           FROM target
          WHERE c.id = target.id`,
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
          // cus-01: contact fields ride along on merge.
          email: keep.email ?? merge.email,
          city: keep.city ?? merge.city,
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
