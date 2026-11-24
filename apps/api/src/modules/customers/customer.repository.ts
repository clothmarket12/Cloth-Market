// Repository seam for customer management (FR-CRM-001..003).
export interface CustomerRecord {
  id: string;
  tenantId: string;
  name: string;
  phone: string;
  email?: string;
  addresses: string[];
  notes?: string;
  totalOrders: number;
  totalSpentPaisa: number;
  lastOrderAt?: string;
  createdAt: string;
}

export interface CustomerUpsert {
  phone: string;
  name?: string;
  address?: string;
}

export abstract class CustomerRepository {
  abstract listCustomers(
    tenantId: string,
    q?: string,
    page?: number,
    pageSize?: number
  ): Promise<{ data: CustomerRecord[]; total: number }>;
  abstract findCustomer(tenantId: string, id: string): Promise<CustomerRecord | undefined>;
  abstract findByPhone(tenantId: string, phone: string): Promise<CustomerRecord | undefined>;
  abstract upsertByPhone(tenantId: string, input: CustomerUpsert): Promise<CustomerRecord>;
  abstract updateAddresses(tenantId: string, phone: string, addresses: string[]): Promise<CustomerRecord | undefined>;
  abstract touchOnOrder(tenantId: string, phone: string, totalPaisa: number): Promise<void>;
  async addSpendOnCollection?(tenantId: string, phone: string, amountPaisa: number): Promise<void>;
  abstract reverseOnRefund(
    tenantId: string,
    phone: string,
    refundPaisa: number,
    decrementOrderCount?: boolean
  ): Promise<void>;
  abstract merge(tenantId: string, keepId: string, mergeId: string): Promise<CustomerRecord>;
}
