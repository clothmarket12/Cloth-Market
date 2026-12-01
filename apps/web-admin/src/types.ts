// Shared shapes for the platform-admin console (ARCH-008 tab split).
// Extracted from App.tsx so tabs and modals import one type module instead
// of duplicating interfaces.

export interface Shop {
  id: string;
  slug: string;
  name: string;
  city: string;
  status: 'pending' | 'approved' | 'suspended' | 'deleted';
  planName: string;
  subscriptionCycle?: string;
  subscriptionStatus?: string;
  // adm-11 (3.16): server-computed MRR and renewal date from listShops.
  subscriptionPeriodEnd?: string | null;
  mrrPaisa: number;
  suspendedReason: string | null;
  createdAt: string;
}

export interface AdminShopDetail {
  id: string;
  slug: string;
  name: string;
  city: string;
  status: 'pending' | 'approved' | 'suspended' | 'deleted';
  suspendedReason: string | null;
  createdAt: string;
  owner: { name: string; phone: string; email: string | null } | null;
  counts: { products: number; orders: number; invoices: number; customers: number };
  settings: { city: string; phone: string; address: string; tax_classes: unknown; invoice_prefix: string };
  planName: string;
  subscriptionCycle?: string;
  subscriptionStatus?: string;
  // SYS2-ADM-002: the shop-detail API exposes the captured payment reference
  // and the pending-subscription request time; the console renders them so
  // "Verify payment" is never a blind action.
  subscriptionPaymentRef?: string | null;
  subscriptionRequestedAt?: string | null;
}

// SYS2-ADM-001: the six lifecycle endpoints each accept ONE source state.
// The console action names map 1:1 to the POST paths.
export type ShopLifecycleAction = 'approve' | 'reject' | 'suspend' | 'reactivate' | 'restore';

export interface AuditEntry {
  actor: string;
  tenantId: string | null;
  action: string;
  resource: string;
  reason?: string;
  at: string;
  // adm-15: joined display fields + before/after diff payload.
  actorLabel?: string | null;
  tenantName?: string | null;
  before?: unknown;
  after?: unknown;
}

// adm-15/adm-09: keyset page envelope shared by shops and audit-log.
export interface PageMeta {
  next_cursor: string | null;
  has_more: boolean;
  total: number;
}

export interface ShopListResponse {
  data: Shop[];
  meta: PageMeta;
}

export interface AuditListResponse {
  data: AuditEntry[];
  meta: PageMeta;
}

export interface PlatformKpis {
  total_shops: number;
  approved_shops: number;
  pending_shops: number;
  suspended_shops: number;
  deleted_shops: number;
  active_subscriptions: number;
  mrr_paisa: number;
}

export interface ApiHealth {
  status?: string;
  db?: string;
  outbox_stuck?: number;
  uptime?: number;
  env?: string;
}

export interface Plan {
  id: string;
  name: string;
  monthlyPricePaisa: number;
  yearlyPricePaisa: number;
  commissionBps: number;
  // adm-10: what GET /admin/plans returns (listAllPlans maps
  // commission_cap_paisa and limits jsonb).
  commissionCapPaisa: number | null;
  limits: Record<string, number>;
  active: boolean;
}

export interface OutboxEventRow {
  id: string;
  tenantId: string;
  // UX-019: optional joined labels — the console falls back to the loaded
  // shops map when the API omits them.
  tenantName?: string | null;
  tenantSlug?: string | null;
  kind: string;
  status: string;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string;
  createdAt: string;
}

export interface OutboxData {
  stats: { status: string; n: number }[];
  stuck: number;
  recent: OutboxEventRow[];
}

export interface UserTenant {
  tenantId: string;
  tenantName: string;
  role: string;
}

export interface AdminUser {
  id: string;
  phone: string;
  email: string;
  name: string;
  status: 'active' | 'blocked';
  locale: string;
  createdAt: string;
  tenants: UserTenant[];
}

export interface AdminUsersMeta {
  page: number;
  page_size: number;
  total: number;
}

export interface AdminUsersResponse {
  data: AdminUser[];
  meta: AdminUsersMeta;
}

export interface AdminReport {
  id: string;
  tenantId: string;
  tenantName: string;
  kind: 'dispute' | 'content';
  targetType: 'order' | 'product' | 'shop';
  targetId: string;
  reason: string;
  status: 'open' | 'resolved' | 'dismissed';
  resolution: string | null;
  outcome: string | null;
  remedyPaisa: number | null;
  reporterName: string | null;
  reporterPhone: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface CaseOrder {
  id: string; tenantId: string; number: string; status: string; source?: string;
  subtotalPaisa: number; discountPaisa: number; taxPaisa: number; shippingPaisa: number;
  totalPaisa: number; paidPaisa: number; codFlag: boolean; trackingNo: string | null;
  timeline: { status: string; at?: string; by?: string; note?: string; amountPaisa?: number }[];
  customerSnapshot: { name?: string; phone?: string; address?: string } | null;
  items: { id: string; variantId: string; name: string; sku: string; qty: number; unitPricePaisa: number; discountPaisa: number; taxPaisa: number; status: string }[];
  payments: { id: string; method: string; amountPaisa: number; status: string; gatewayRef: string | null; capturedAt: string | null; refunds: unknown[] }[];
  saleInvoice: { number: string; totalPaisa: number; voided: boolean } | null;
  creditNotes: { number: string; amountPaisa: number; createdAt: string }[];
  shop: { id: string; slug: string; name: string } | null;
  createdAt: string;
}

export interface CaseTarget {
  targetType: string;
  order?: CaseOrder;
  product?: { id: string; name: string; status: string; brand: string | null; shop: { name: string; slug: string; status: string; suspendedReason: string | null } | null; variants: { sku: string; pricePaisa: number; stock: number }[]; images: unknown[] };
  shop?: { id: string; slug: string; name: string; status: string; suspendedReason: string | null };
}

export interface ReportDetail extends AdminReport {
  resolvedByName: string | null;
  target: CaseTarget | null;
  history: { at: string; actor: string | null; action: string; reason: string | null; after: unknown }[];
}

export interface AdminReportsMeta {
  page: number;
  page_size: number;
  total: number;
}

export interface AdminReportsResponse {
  data: AdminReport[];
  meta: AdminReportsMeta;
}

export interface PlatformSetting {
  key: string;
  set: boolean;
  preview: string;
  // adm-19: typed schema metadata (absent on legacy read-only keys).
  type?: 'boolean' | 'integer' | 'string' | 'enum';
  value?: string;
  reserved?: boolean;
  legacy?: boolean;
  source?: 'schema' | 'legacy';
  doc?: string;
}

export type Tab = 'shops' | 'billing' | 'outbox' | 'users' | 'reports' | 'ops' | 'settings';

// adm-25: in-console shop workspace (reason + one-time support-session TTL).
export interface Workspace {
  shop: Shop;
  reason: string;
  session: { expires_in: number };
}

// ADM-007: a freshly minted one-time support link kept in the console when a
// popup blocker prevented the pre-opened dashboard tab from being navigated.
export interface SupportLink {
  shopId: string;
  url: string;
  expiresIn: number;
  createdAt: number;
}

export interface DunningResult {
  dunning: number;
  suspended: number;
  at: string;
}

export interface ConfirmRequest {
  message: string;
  resolve: (ok: boolean) => void;
}

export interface PromptRequest {
  message: string;
  defaultValue: string;
  resolve: (value: string | null) => void;
}
