import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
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
      const size = Math.min(pageSize || 20, 100);
      const p = Math.max(page || 1, 1);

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

  async findByPhone(tenantId: string, phone: string): Promise<CustomerRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const c = await em.getRepository(CustomerEntity).findOne({ where: { tenantId, phone } });
      return c ? this.toRecord(c) : undefined;
    });
  }

  async upsertByPhone(tenantId: string, input: CustomerUpsert): Promise<CustomerRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(CustomerEntity);
      let customer = await repo.findOne({ where: { tenantId, phone: input.phone } });
      if (customer) {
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
            name: input.name ?? input.phone,
            phone: input.phone,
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
  async updateAddresses(tenantId: string, phone: string, addresses: string[]): Promise<CustomerRecord | undefined> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(CustomerEntity);
      // (tenant_id, phone) has no unique constraint, so find-then-save.
      let customer = await repo.findOne({ where: { tenantId, phone } });
      if (customer) {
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

  async touchOnOrder(tenantId: string, phone: string, totalPaisa: number): Promise<void> {
    await withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      await em.query(
        'UPDATE customers SET total_orders = total_orders + 1, total_spent_paisa = total_spent_paisa + $1, last_order_at = now(), updated_at = now() WHERE tenant_id = $2 AND phone = $3',
        [totalPaisa, tenantId, phone]
      );
    });
  }

  async merge(tenantId: string, keepId: string, mergeId: string): Promise<CustomerRecord> {
    return withTx(this.dataSource, async (em) => {
      await this.scope(em, tenantId);
      const repo = em.getRepository(CustomerEntity);
      const keep = await repo.findOne({ where: { id: keepId, tenantId } });
      const merge = await repo.findOne({ where: { id: mergeId, tenantId } });
      if (!keep || !merge) throw new Error('CUSTOMER_NOT_FOUND');
      const addresses = [...(keep.addresses ?? [])];
      for (const a of merge.addresses ?? []) if (!addresses.includes(a)) addresses.push(a);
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
