// Repository seam for customer management (FR-CRM-001..003).
export interface CustomerRecord {
  id: string;
  tenantId: string;
  name: string;
  phone: string;
  email?: string;
  city?: string;
  addresses: string[];
  notes?: string;
  totalOrders: number;
  totalSpentPaisa: number;
  lastOrderAt?: string;
  createdAt: string;
  archivedAt?: string;
}

export interface CustomerUpsert {
  phone: string;
  name?: string;
  address?: string;
}

// cus-01: explicit lifecycle inputs (FR-CRM-001/003).
export interface CustomerCreateInput {
  phone: string;
  name?: string;
  email?: string | null;
  city?: string | null;
  addresses?: string[];
  notes?: string | null;
}

export interface CustomerUpdateInput {
  name?: string;
  email?: string | null; // null/'' clears
  city?: string | null; // null/'' clears
  addresses?: string[];
  notes?: string | null; // null/'' clears
}

// cus-01: FR-CRM-002 detail — row plus order history and invoices.
export interface CustomerDetailRecord extends CustomerRecord {
  orders: {
    id: string;
    number: string;
    status: string;
    totalPaisa: number;
    codFlag: boolean;
    createdAt: string;
  }[];
  invoices: {
    id: string;
    number: string;
    type: string;
    totalPaisa: number;
    voided: boolean;
    createdAt: string;
    orderNumber: string | null;
  }[];
}

export abstract class CustomerRepository {
  abstract listCustomers(
    tenantId: string,
    q?: string,
    page?: number,
    pageSize?: number,
    includeArchived?: boolean
  ): Promise<{ data: CustomerRecord[]; total: number }>;
  abstract findCustomer(tenantId: string, id: string): Promise<CustomerRecord | undefined>;
  abstract findByPhone(tenantId: string, phone: string): Promise<CustomerRecord | undefined>;
  abstract upsertByPhone(tenantId: string, input: CustomerUpsert): Promise<CustomerRecord>;
  abstract updateAddresses(tenantId: string, phone: string, addresses: string[]): Promise<CustomerRecord | undefined>;
  // cus-01: explicit lifecycle (create throws Error('PHONE_EXISTS') on duplicate).
  abstract createCustomer(tenantId: string, input: CustomerCreateInput): Promise<CustomerRecord>;
  abstract updateCustomer(tenantId: string, id: string, patch: CustomerUpdateInput): Promise<CustomerRecord | undefined>;
  abstract archiveCustomer(tenantId: string, id: string): Promise<boolean>;
  abstract findCustomerDetail(tenantId: string, id: string): Promise<CustomerDetailRecord | undefined>;
  abstract updateProfile(
    tenantId: string,
    phone: string,
    patch: { email?: string | null; city?: string | null }
  ): Promise<CustomerRecord | undefined>;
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
