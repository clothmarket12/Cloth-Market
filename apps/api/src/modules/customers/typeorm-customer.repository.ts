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

  async upsertByPhone(tenantId: string, input: CustomerUpsert): Promise<CustomerRecord> {
    const phone = normalizePhone(input.phone);
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(CustomerEntity);
      let customer = await repo
        .createQueryBuilder('c')
        .where('c.tenantId = :tenantId', { tenantId })
        .andWhere('(c.phone = :phone OR c.phone = :rawPhone OR normalize_pk_phone(c.phone) = :phone)', {
          phone,
          rawPhone: input.phone
        })
        .getOne();
      if (customer) {
        customer.phone = phone;
        if (input.name) customer.name = input.name;
        if (input.address) {
          const addresses = [...(customer.addresses ?? [])];
          if (!addresses.includes(input.address)) addresses.push(input.address);
          customer.addresses = addresses;
        }
        customer.updatedAt = new Date();
        await repo.save(customer);
      } else {
        customer = await repo.save(
          repo.create({
            id: randomUUID(),
            tenantId,
            userId: null,
            name: input.name ?? phone,
            phone,
            email: null,
            addresses: input.address ? [input.address] : [],
            notes: null,
            totalOrders: 0,
            totalSpentPaisa: 0,
            lastOrderAt: null,
            createdAt: new Date(),
            updatedAt: new Date()
          })
        );
      }
      return this.toRecord(customer);
    });
  }

  // FR-STF-006: replace the customer's saved addresses (address book).
  async updateAddresses(tenantId: string, rawPhone: string, addresses: string[]): Promise<CustomerRecord | undefined> {
    const phone = normalizePhone(rawPhone);
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(CustomerEntity);
      // (tenant_id, phone) has no unique constraint, so find-then-save.
      let customer = await repo
        .createQueryBuilder('c')
        .where('c.tenantId = :tenantId', { tenantId })
        .andWhere('(c.phone = :phone OR c.phone = :rawPhone OR normalize_pk_phone(c.phone) = :phone)', {
          phone,
          rawPhone
        })
        .getOne();
      if (customer) {
        customer.phone = phone;
        customer.addresses = addresses;
        customer.updatedAt = new Date();
        await repo.save(customer);
      } else {
        // A customer can OTP in before ever ordering — create the row.
        customer = await repo.save(
          repo.create({
            id: randomUUID(),
            tenantId,
            userId: null,
            name: phone,
            phone,
            email: null,
            addresses,
            notes: null,
            totalOrders: 0,
            totalSpentPaisa: 0,
            lastOrderAt: null,
            createdAt: new Date(),
            updatedAt: new Date()
          })
        );
      }
      return this.toRecord(customer);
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
