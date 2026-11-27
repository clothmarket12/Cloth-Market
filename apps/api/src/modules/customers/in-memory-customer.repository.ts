import { HttpException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  CustomerCreateInput,
  CustomerDetailRecord,
  CustomerRecord,
  CustomerRepository,
  CustomerUpdateInput,
  CustomerUpsert
} from './customer.repository';

@Injectable()
export class InMemoryCustomerRepository extends CustomerRepository {
  private readonly customers: CustomerRecord[] = [];

  async listCustomers(
    tenantId: string,
    q?: string,
    page?: number,
    pageSize?: number,
    includeArchived = false
  ): Promise<{ data: CustomerRecord[]; total: number }> {
    let list = this.customers.filter((c) => c.tenantId === tenantId);
    if (q) {
      const needle = q.toLowerCase();
      list = list.filter((c) => c.name.toLowerCase().includes(needle) || c.phone.includes(needle));
    }
    // cus-01: archived rows are excluded by default.
    if (!includeArchived) list = list.filter((c) => !c.archivedAt);
    list = [...list].sort((a, b) => b.totalSpentPaisa - a.totalSpentPaisa);
    const total = list.length;
    const rawSize = Number(pageSize);
    const size = Math.min(Math.max(Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 20, 1), 100);
    const rawPage = Number(page);
    const p = Math.max(Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1, 1);
    return { data: list.slice((p - 1) * size, p * size), total };
  }

  async findCustomer(tenantId: string, id: string): Promise<CustomerRecord | undefined> {
    return this.customers.find((c) => c.tenantId === tenantId && c.id === id);
  }

  async findByPhone(tenantId: string, phone: string): Promise<CustomerRecord | undefined> {
    return this.customers.find((c) => c.tenantId === tenantId && c.phone === phone);
  }

  async upsertByPhone(tenantId: string, input: CustomerUpsert): Promise<CustomerRecord> {
    const existing = await this.findByPhone(tenantId, input.phone);
    if (existing) {
      if (input.name) existing.name = input.name;
      if (input.address && !existing.addresses.includes(input.address)) existing.addresses.push(input.address);
      // cus-01: real activity re-activates an archived row.
      delete existing.archivedAt;
      return existing;
    }
    const record: CustomerRecord = {
      id: randomUUID(),
      tenantId,
      name: input.name ?? input.phone,
      phone: input.phone,
      addresses: input.address ? [input.address] : [],
      totalOrders: 0,
      totalSpentPaisa: 0,
      createdAt: new Date().toISOString()
    };
    this.customers.push(record);
    return record;
  }

  async updateAddresses(tenantId: string, phone: string, addresses: string[]): Promise<CustomerRecord | undefined> {
    let customer = await this.findByPhone(tenantId, phone);
    if (!customer) {
      customer = await this.upsertByPhone(tenantId, { phone });
    }
    customer.addresses = addresses;
    delete customer.archivedAt;
    return customer;
  }

  // cus-01: explicit lifecycle (FR-CRM-003).
  async createCustomer(tenantId: string, input: CustomerCreateInput): Promise<CustomerRecord> {
    if (await this.findByPhone(tenantId, input.phone)) throw new Error('PHONE_EXISTS');
    const record: CustomerRecord = {
      id: randomUUID(),
      tenantId,
      name: input.name ?? input.phone,
      phone: input.phone,
      email: input.email || undefined,
      city: input.city || undefined,
      addresses: input.addresses ?? [],
      notes: input.notes || undefined,
      totalOrders: 0,
      totalSpentPaisa: 0,
      createdAt: new Date().toISOString()
    };
    this.customers.push(record);
    return record;
  }

  async updateCustomer(tenantId: string, id: string, patch: CustomerUpdateInput): Promise<CustomerRecord | undefined> {
    const c = await this.findCustomer(tenantId, id);
    if (!c) return undefined;
    if (patch.name !== undefined && patch.name !== null) c.name = patch.name;
    if (patch.email !== undefined) c.email = patch.email === null || patch.email === '' ? undefined : patch.email;
    if (patch.city !== undefined) c.city = patch.city === null || patch.city === '' ? undefined : patch.city;
    if (patch.addresses !== undefined && patch.addresses !== null) c.addresses = patch.addresses;
    if (patch.notes !== undefined) c.notes = patch.notes === null || patch.notes === '' ? undefined : patch.notes;
    return c;
  }

  async archiveCustomer(tenantId: string, id: string): Promise<boolean> {
    const c = await this.findCustomer(tenantId, id);
    if (!c) return false;
    c.archivedAt = new Date().toISOString();
    return true;
  }

  async findCustomerDetail(tenantId: string, id: string): Promise<CustomerDetailRecord | undefined> {
    const c = await this.findCustomer(tenantId, id);
    if (!c) return undefined;
    return { ...c, orders: [], invoices: [] };
  }

  async updateProfile(
    tenantId: string,
    phone: string,
    patch: { email?: string | null; city?: string | null }
  ): Promise<CustomerRecord | undefined> {
    let c = await this.findByPhone(tenantId, phone);
    if (!c) c = await this.upsertByPhone(tenantId, { phone });
    if (patch.email !== undefined) c.email = patch.email === null || patch.email === '' ? undefined : patch.email;
    if (patch.city !== undefined) c.city = patch.city === null || patch.city === '' ? undefined : patch.city;
    delete c.archivedAt;
    return c;
  }

  async touchOnOrder(tenantId: string, phone: string, totalPaisa: number): Promise<void> {
    const customer = await this.findByPhone(tenantId, phone);
    if (!customer) return;
    customer.totalOrders += 1;
    customer.totalSpentPaisa += Math.max(0, totalPaisa);
    customer.lastOrderAt = new Date().toISOString();
  }

  async addSpendOnCollection(tenantId: string, phone: string, amountPaisa: number): Promise<void> {
    const customer = await this.findByPhone(tenantId, phone);
    if (!customer) return;
    customer.totalSpentPaisa += Math.max(0, amountPaisa);
  }

  async reverseOnRefund(
    tenantId: string,
    phone: string,
    refundPaisa: number,
    decrementOrderCount = false
  ): Promise<void> {
    const customer = await this.findByPhone(tenantId, phone);
    if (!customer) return;
    if (decrementOrderCount) {
      customer.totalOrders = Math.max(0, customer.totalOrders - 1);
    }
    customer.totalSpentPaisa = Math.max(0, customer.totalSpentPaisa - Math.max(0, refundPaisa));
  }

  async merge(tenantId: string, keepId: string, mergeId: string): Promise<CustomerRecord> {
    const keep = await this.findCustomer(tenantId, keepId);
    const merge = await this.findCustomer(tenantId, mergeId);
    if (!keep || !merge) throw new HttpException('CUSTOMER_NOT_FOUND', 404);
    for (const a of merge.addresses) if (!keep.addresses.includes(a)) keep.addresses.push(a);
    keep.email = keep.email ?? merge.email;
    keep.city = keep.city ?? merge.city;
    keep.notes = (keep.notes ? keep.notes + ' · ' : '') + 'merged from ' + merge.phone;
    keep.totalOrders += merge.totalOrders;
    keep.totalSpentPaisa += merge.totalSpentPaisa;
    const idx = this.customers.indexOf(merge);
    if (idx >= 0) this.customers.splice(idx, 1);
    return keep;
  }
}
