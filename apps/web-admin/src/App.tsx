import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ADMIN_TOKEN_KEY,
  API,
  ApiError,
  buildAdminHeaders,
  fetchWithRefresh,
  logoutAdminSession,
  saveAdminSession,
  setSessionExpiredHandler
} from './lib/session';

const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
const DASHBOARD_URL = (metaEnv.VITE_DASHBOARD_URL ?? 'http://localhost:3003').replace(/\/$/, '');

interface Shop {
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

interface AdminShopDetail {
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
}

interface AuditEntry {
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
interface PageMeta {
  next_cursor: string | null;
  has_more: boolean;
  total: number;
}

interface ShopListResponse {
  data: Shop[];
  meta: PageMeta;
}

interface AuditListResponse {
  data: AuditEntry[];
  meta: PageMeta;
}

interface PlatformKpis {
  total_shops: number;
  approved_shops: number;
  pending_shops: number;
  suspended_shops: number;
  deleted_shops: number;
  active_subscriptions: number;
  mrr_paisa: number;
}

interface ApiHealth {
  status?: string;
  db?: string;
  outbox_stuck?: number;
  uptime?: number;
  env?: string;
}

interface Plan {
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

interface OutboxEventRow {
  id: string;
  tenantId: string;
  kind: string;
  status: string;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string;
  createdAt: string;
}

interface OutboxData {
  stats: { status: string; n: number }[];
  stuck: number;
  recent: OutboxEventRow[];
}

// adm-21: shared modal accessibility — first control focused on open, Escape
// closes, Tab trapped, focus restored to the pre-modal trigger on close.
// Review fix: the pre-modal trigger is captured ONCE on mount and onClose is
// held in a ref, so a mid-modal re-render (e.g. a background refresh setting
// the error banner) can never re-capture a node INSIDE the modal and break
// the focus restore.
function useModalA11y<T extends HTMLElement>(onClose: () => void) {
  const ref = useRef<T>(null);
  const prevRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const node = ref.current;
    const prev = (document.activeElement as HTMLElement | null) ?? null;
    prevRef.current = prev;
    const focusable = () =>
      Array.from(
        node?.querySelectorAll<HTMLElement>('button, input, select, [href], [tabindex]:not([tabindex="-1"])') ?? []
      );
    focusable()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const els = focusable();
      if (els.length === 0) return;
      const first = els[0];
      const last = els[els.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      prevRef.current?.focus();
    };
  }, []);
  return ref;
}

// In-app modal replacements for native confirm()/prompt() (cycle-3 deferral).
// Native dialogs block the tab and break the admin theme; these keep the
// exact semantics the call sites rely on (resolve with boolean / string|null).
function ConfirmModal(props: {
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ref = useModalA11y<HTMLDivElement>(props.onCancel);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <div ref={ref} className="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <h3 id="confirm-title">Confirm action</h3>
        <p>{props.message}</p>
        <div className="modal-actions">
          <button type="button" className="btn small ghost" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="button" className="btn small" onClick={props.onConfirm}>
            Confirm
          </button>
        </div>
      </div>
    </div>
  );
}

function PromptModal(props: {
  message: string;
  defaultValue?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(props.defaultValue ?? '');
  const ref = useModalA11y<HTMLFormElement>(props.onCancel);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <form
        ref={ref}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="prompt-title"
        onSubmit={(e) => {
          e.preventDefault();
          props.onSubmit(value);
        }}
      >
        <h3 id="prompt-title">Input required</h3>
        <p>{props.message}</p>
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-label="Input value"
        />
        <div className="modal-actions">
          <button type="button" className="btn small ghost" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn small">
            OK
          </button>
        </div>
      </form>
    </div>
  );
}

// adm-10: create/edit form for the admin plan catalogue (POST/PATCH /admin/plans).
// Inputs are rupees and percent; the request body carries paisa and basis
// points so it satisfies AdminPlanDto exactly. onSave returns an error string
// on failure (modal stays open) or null on success (App closes it).
// Review folds: blank price/limit inputs are rejected (Number('') === 0 must
// never silently create a 0-paisa plan or 0-limits). In no-database dev mode
// the toggle does not persist (in-memory catalogue stays active-only) — the
// server-side listAllPlans is DB-backed in all real deployments.
function PlanFormModal(props: {
  plan: Plan | null;
  onSave: (body: Record<string, unknown>) => Promise<string | null>;
  onCancel: () => void;
}) {
  const init = props.plan;
  const [name, setName] = useState(init?.name ?? '');
  const [monthlyRs, setMonthlyRs] = useState(init ? String(init.monthlyPricePaisa / 100) : '');
  const [yearlyRs, setYearlyRs] = useState(init ? String(init.yearlyPricePaisa / 100) : '');
  const [commissionPct, setCommissionPct] = useState(init ? String(init.commissionBps / 100) : '0');
  const [capRs, setCapRs] = useState(
    init && init.commissionCapPaisa != null ? String(init.commissionCapPaisa / 100) : ''
  );
  const [products, setProducts] = useState(String(init?.limits?.products ?? 500));
  const [staff, setStaff] = useState(String(init?.limits?.staff ?? 5));
  const [active, setActive] = useState(init?.active ?? true);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  // dash-10 review fix: Escape dismisses the modal (a11y parity with the
  // other dialogs).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.onCancel]);

  const submit = async () => {
    const trimmed = name.trim();
    if (monthlyRs.trim() === '') {
      setFormError('Monthly price is required.');
      return;
    }
    if (yearlyRs.trim() === '') {
      setFormError('Yearly price is required.');
      return;
    }
    if (products.trim() === '') {
      setFormError('Product limit is required.');
      return;
    }
    if (staff.trim() === '') {
      setFormError('Staff limit is required.');
      return;
    }
    // dash-10 review fix: Number('') === 0 — a cleared commission field must
    // never silently zero an existing plan's commission_bps.
    if (commissionPct.trim() === '') {
      setFormError('Commission is required.');
      return;
    }
    const monthly = Number(monthlyRs);
    const yearly = Number(yearlyRs);
    const commission = Number(commissionPct);
    const cap = capRs.trim() === '' ? null : Number(capRs);
    const productLimit = Number(products);
    const staffLimit = Number(staff);
    if (!trimmed) {
      setFormError('Plan name is required.');
      return;
    }
    if (!Number.isFinite(monthly) || monthly < 0) {
      setFormError('Monthly price must be a non-negative number.');
      return;
    }
    if (!Number.isFinite(yearly) || yearly < 0) {
      setFormError('Yearly price must be a non-negative number.');
      return;
    }
    if (!Number.isFinite(commission) || commission < 0 || commission > 100) {
      setFormError('Commission must be between 0 and 100%.');
      return;
    }
    if (cap !== null && (!Number.isFinite(cap) || cap < 0)) {
      setFormError('Commission cap must be empty or a non-negative number.');
      return;
    }
    if (!Number.isInteger(productLimit) || productLimit < 0) {
      setFormError('Product limit must be a whole number 0 or more.');
      return;
    }
    if (!Number.isInteger(staffLimit) || staffLimit < 0) {
      setFormError('Staff limit must be a whole number 0 or more.');
      return;
    }
    setFormError('');
    setSaving(true);
    const err = await props.onSave({
      name: trimmed,
      monthly_price_paisa: Math.round(monthly * 100),
      yearly_price_paisa: Math.round(yearly * 100),
      commission_bps: Math.round(commission * 100),
      commission_cap_paisa: cap === null ? null : Math.round(cap * 100),
      // PATCH replaces the limits jsonb wholesale (COALESCE on the column), so
      // spread the existing object to preserve keys the form does not show.
      limits: { ...(init?.limits ?? {}), products: productLimit, staff: staffLimit },
      active
    });
    if (err) {
      setFormError(err);
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <form
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="plan-modal-title"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h3 id="plan-modal-title">{init ? 'Edit plan' : 'New plan'}</h3>
        <div className="row2">
          <label>
            Plan name
            <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </label>
          <label>
            Monthly (Rs)
            <input inputMode="decimal" value={monthlyRs} onChange={(e) => setMonthlyRs(e.target.value)} />
          </label>
        </div>
        <div className="row2">
          <label>
            Yearly (Rs)
            <input inputMode="decimal" value={yearlyRs} onChange={(e) => setYearlyRs(e.target.value)} />
          </label>
          <label>
            Commission (%)
            <input inputMode="decimal" value={commissionPct} onChange={(e) => setCommissionPct(e.target.value)} />
          </label>
        </div>
        <div className="row2">
          <label>
            Commission cap (Rs, optional)
            <input inputMode="decimal" value={capRs} onChange={(e) => setCapRs(e.target.value)} />
          </label>
          <label>
            Product limit
            <input inputMode="numeric" value={products} onChange={(e) => setProducts(e.target.value)} />
          </label>
          <label>
            Staff limit
            <input inputMode="numeric" value={staff} onChange={(e) => setStaff(e.target.value)} />
          </label>
        </div>
        <label className="check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          Active (visible in the public catalogue)
        </label>
        {formError && <p className="error" role="alert">{formError}</p>}
        <div className="modal-actions">
          <button type="button" className="btn small ghost" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn small" disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}

// adm-12: subscribe form — plan select (ACTIVE plans only, no free-text
// lookup), cycle select (kills the silent invalid-cycle no-op), and a
// required reason whenever the shop currently holds an effective
// subscription (the reason is recorded in the audit log and on the retired
// row). Server errors keep the modal open (PlanFormModal pattern).
function SubscribeFormModal(props: {
  shop: Shop;
  plans: Plan[];
  onSave: (body: { plan_id: string; cycle: 'monthly' | 'yearly'; reason?: string }) => Promise<string | null>;
  onCancel: () => void;
}) {
  const activePlans = props.plans.filter((p) => p.active);
  const needsReason = ['active', 'trial', 'dunning'].includes(props.shop.subscriptionStatus ?? '');
  const [planId, setPlanId] = useState(activePlans[0]?.id ?? '');
  const [cycle, setCycle] = useState<'monthly' | 'yearly'>(
    props.shop.subscriptionCycle === 'yearly' ? 'yearly' : 'monthly'
  );
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.onCancel]);

  const submit = async () => {
    if (!planId) {
      setFormError('Choose an active plan.');
      return;
    }
    if (needsReason && reason.trim() === '') {
      setFormError('A cancellation reason for the current subscription is required.');
      return;
    }
    setFormError('');
    setSaving(true);
    const err = await props.onSave({
      plan_id: planId,
      cycle,
      ...(needsReason ? { reason: reason.trim() } : {})
    });
    if (err) {
      setFormError(err);
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.onCancel()}>
      <form
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="subscribe-modal-title"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h3 id="subscribe-modal-title">Subscribe {props.shop.name}</h3>
        <label>
          Plan
          <select value={planId} onChange={(e) => setPlanId(e.target.value)} autoFocus>
            {activePlans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Cycle
          <select value={cycle} onChange={(e) => setCycle(e.target.value as 'monthly' | 'yearly')}>
            <option value="monthly">Monthly</option>
            <option value="yearly">Yearly</option>
          </select>
        </label>
        {needsReason && (
          <label>
            Cancellation reason for the current subscription (recorded in the audit log)
            <input value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
        )}
        {formError && <p className="error" role="alert">{formError}</p>}
        <div className="modal-actions">
          <button type="button" className="btn small ghost" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn small" disabled={saving}>
            {saving ? 'Saving…' : 'Subscribe'}
          </button>
        </div>
      </form>
    </div>
  );
}

interface UserTenant {
  tenantId: string;
  tenantName: string;
  role: string;
}

interface AdminUser {
  id: string;
  phone: string;
  email: string;
  name: string;
  status: 'active' | 'blocked';
  locale: string;
  createdAt: string;
  tenants: UserTenant[];
}

interface AdminUsersMeta {
  page: number;
  page_size: number;
  total: number;
}

interface AdminUsersResponse {
  data: AdminUser[];
  meta: AdminUsersMeta;
}

interface AdminReport {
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

interface CaseOrder {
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

interface CaseTarget {
  targetType: string;
  order?: CaseOrder;
  product?: { id: string; name: string; status: string; brand: string | null; shop: { name: string; slug: string; status: string; suspendedReason: string | null } | null; variants: { sku: string; pricePaisa: number; stock: number }[]; images: unknown[] };
  shop?: { id: string; slug: string; name: string; status: string; suspendedReason: string | null };
}

interface ReportDetail extends AdminReport {
  resolvedByName: string | null;
  target: CaseTarget | null;
  history: { at: string; actor: string | null; action: string; reason: string | null; after: unknown }[];
}

interface AdminReportsMeta {
  page: number;
  page_size: number;
  total: number;
}

interface AdminReportsResponse {
  data: AdminReport[];
  meta: AdminReportsMeta;
}

interface PlatformSetting {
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

async function api(path: string, method = 'GET', body?: unknown, token?: string): Promise<unknown> {
  // adm-03: only requests that carried the stored admin JWT may trigger a
  // refresh; /auth/* endpoints and explicit-token flows (TOTP enroll) never do.
  const usedStoredToken =
    token === undefined && Boolean(typeof window !== 'undefined' && localStorage.getItem(ADMIN_TOKEN_KEY));
  const res = await fetchWithRefresh(
    path,
    {
      method,
      headers: token
        ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }
        : buildAdminHeaders(),
      body: body === undefined ? undefined : JSON.stringify(body)
    },
    usedStoredToken && !path.startsWith('/auth/')
  );
  const json = await res.json();
  if (!res.ok) throw new ApiError(res.status, json);
  return json;
}

// adm-16: the order payload inside a dispute case (items/payments/timeline/
// credit notes/customer/shop).
function OrderCaseBlock({ order }: { order: CaseOrder }) {
  const rs = (p: number) => 'Rs ' + (p / 100).toFixed(2);
  return (
    <div style={{ marginTop: 8 }}>
      <div className="row2" style={{ flexWrap: 'wrap', gap: 10, marginBottom: 8 }}>
        <span className={'badge ' + (order.status === 'cancelled' ? 'muted' : order.status === 'delivered' ? 'ok' : 'info')}>{order.status}</span>
        <span className="small">{order.number}</span>
        <span className="small">total {rs(order.totalPaisa)}</span>
        <span className="small">paid {rs(order.paidPaisa)}</span>
        <span className="small">{order.codFlag ? 'COD' : 'prepaid'}</span>
        {order.trackingNo && <span className="small">tracking {order.trackingNo}</span>}
        <span className="small">shop {order.shop?.name}</span>
      </div>
      {order.customerSnapshot && (
        <p className="small" style={{ margin: '0 0 8px' }}>
          Customer: {order.customerSnapshot.name ?? '—'} · {order.customerSnapshot.phone ?? '—'} · {order.customerSnapshot.address ?? '—'}
        </p>
      )}
      {order.items.length > 0 && (
        <table>
          <thead><tr><th>SKU</th><th>Item</th><th>Qty</th><th>Unit</th><th>Disc</th><th>Tax</th><th>Status</th></tr></thead>
          <tbody>
            {order.items.map((i) => (
              <tr key={i.id}>
                <td className="small">{i.sku}</td><td className="small">{i.name}</td><td className="small">{i.qty}</td>
                <td className="small">{rs(i.unitPricePaisa)}</td><td className="small">{rs(i.discountPaisa)}</td><td className="small">{rs(i.taxPaisa)}</td><td className="small">{i.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {order.payments.length > 0 && (
        <table>
          <thead><tr><th>Method</th><th>Amount</th><th>Status</th><th>Refunds</th></tr></thead>
          <tbody>
            {order.payments.map((p) => (
              <tr key={p.id}>
                <td className="small">{p.method}</td><td className="small">{rs(p.amountPaisa)}</td><td className="small">{p.status}</td>
                <td className="small">{(p.refunds ?? []).length} record(s)</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {order.creditNotes.length > 0 && (
        <p className="small" style={{ margin: '0 0 8px' }}>
          Credit notes: {order.creditNotes.map((c) => c.number + ' (' + rs(c.amountPaisa) + ')').join(', ')}
        </p>
      )}
      {order.timeline.length > 0 && (
        <p className="small" style={{ margin: '0 0 8px', color: 'var(--muted)' }}>
          Timeline: {order.timeline.map((t) => t.status + (t.at ? ' ' + new Date(t.at).toLocaleString() : '')).join(' → ')}
        </p>
      )}
    </div>
  );
}

// adm-15: date inputs are `YYYY-MM-DD`; convert to an inclusive ISO timestamp.
function dateInputToIso(raw: string, endOfDay: boolean): string | null {
  const v = raw.trim();
  if (!v) return null;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(v) ? v + (endOfDay ? 'T23:59:59.999Z' : 'T00:00:00.000Z') : v;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// Compact number formatting for KPI cards: 999 → "999", 1200 → "1.2k", 3.4 L, 5.6 Cr.
function compact(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 10000000) return (n / 10000000).toFixed(1) + ' Cr';
  if (abs >= 100000) return (n / 100000).toFixed(1) + ' L';
  if (abs >= 1000) return (n / 1000).toFixed(1) + 'k';
  return String(n);
}

export default function App() {
  const [tab, setTab] = useState<'shops' | 'billing' | 'outbox' | 'users' | 'reports' | 'ops' | 'settings'>('shops');
  const [shops, setShops] = useState<Shop[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  // adm-09: shops filters + keyset envelope state.
  const [shopSearch, setShopSearch] = useState('');
  const [shopQuery, setShopQuery] = useState('');
  const [shopStatus, setShopStatus] = useState<'' | Shop['status']>('');
  const [shopPlan, setShopPlan] = useState('');
  const [shopMeta, setShopMeta] = useState<PageMeta>({ next_cursor: null, has_more: false, total: 0 });
  const [shopsLoadingMore, setShopsLoadingMore] = useState(false);
  // adm-15: audit filters (applied via Apply) + keyset envelope state.
  const [auditActionInput, setAuditActionInput] = useState('');
  const [auditActorInput, setAuditActorInput] = useState('');
  const [auditTenantInput, setAuditTenantInput] = useState('');
  const [auditFromInput, setAuditFromInput] = useState('');
  const [auditToInput, setAuditToInput] = useState('');
  const [auditFilters, setAuditFilters] = useState({ action: '', actor: '', tenant: '', from: '', to: '' });
  const [auditMeta, setAuditMeta] = useState<PageMeta>({ next_cursor: null, has_more: false, total: 0 });
  const [auditLoadingMore, setAuditLoadingMore] = useState(false);
  const [outbox, setOutbox] = useState<OutboxData | null>(null);
  // adm-25: in-console shop workspace. adm-06: every dashboard deep link
  // re-mints a fresh single-use support code — the scoped token is NEVER
  // stored or rendered in the console, so the workspace keeps only the
  // code TTL from the initial (audited) mint.
  const [workspace, setWorkspace] = useState<{
    shop: Shop;
    reason: string;
    session: { expires_in: number };
  } | null>(null);
  // adm-13: outbox load failures get their own inline error + Retry instead
  // of silently pretending the tab is still loading.
  const [outboxError, setOutboxError] = useState('');
  // adm-13: the shops/billing/audit list refresh is tracked separately so
  // empty states only render AFTER the first load settles.
  const [listLoading, setListLoading] = useState(true);
  // adm-14: per-shop in-flight guard for lifecycle actions (disables all
  // action buttons while a POST is pending and shows a Working… label).
  const [shopBusy, setShopBusy] = useState<string | null>(null);
  // adm-12: subscribe-form modal state.
  const [subscribeModal, setSubscribeModal] = useState<{ shop: Shop } | null>(null);
  const [shopDetail, setShopDetail] = useState<AdminShopDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState('');
  const [dark, setDark] = useState(() => localStorage.getItem('cm-theme') === 'dark');
  const [hasToken, setHasToken] = useState(() => Boolean(localStorage.getItem('cm-admin-token')));
  const [showLogin, setShowLogin] = useState(false);
  const [loginPhone, setLoginPhone] = useState('03009999999');
  const [loginOtp, setLoginOtp] = useState('');
  const [loginTotp, setLoginTotp] = useState('');
  // ADM-01: first-sign-in TOTP enrollment for platform admins.
  const [totpEnroll, setTotpEnroll] = useState<{ token: string; phone: string; secret?: string; otpauthUrl?: string } | null>(null);
  const [enrollCode, setEnrollCode] = useState('');
  const [enrollMsg, setEnrollMsg] = useState('');
  const [devOtpHint, setDevOtpHint] = useState('');
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [usersMeta, setUsersMeta] = useState<AdminUsersMeta>({ page: 1, page_size: 20, total: 0 });
  const [usersLoading, setUsersLoading] = useState(false);
  const [userInput, setUserInput] = useState('');
  const [userQuery, setUserQuery] = useState('');
  const [userPage, setUserPage] = useState(1);
  const [settings, setSettings] = useState<PlatformSetting[] | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingKey, setSettingKey] = useState('');
  const [settingValue, setSettingValue] = useState('');
  const [settingSaving, setSettingSaving] = useState(false);
  // adm-19: draft values for the typed integer/string controls.
  const [settingDrafts, setSettingDrafts] = useState<Record<string, string>>({});
  const [settingBusyKey, setSettingBusyKey] = useState<string | null>(null);
  const [reports, setReports] = useState<AdminReport[] | null>(null);
  const [reportsMeta, setReportsMeta] = useState<AdminReportsMeta>({ page: 1, page_size: 20, total: 0 });
  const [reportsLoading, setReportsLoading] = useState(false);
  const [reportKind, setReportKind] = useState<AdminReport['kind'] | ''>('');
  const [reportStatus, setReportStatus] = useState<AdminReport['status'] | ''>('');
  const [reportPage, setReportPage] = useState(1);
  // adm-16: case workflow — selection for bulk actions, detail panel state,
  // and a per-report (or 'bulk') in-flight guard.
  const [reportSelection, setReportSelection] = useState<Set<string>>(new Set());
  const [reportDetail, setReportDetail] = useState<ReportDetail | null>(null);
  const [reportDetailLoading, setReportDetailLoading] = useState(false);
  const [reportBusy, setReportBusy] = useState<string | null>(null);
  const [kpis, setKpis] = useState<PlatformKpis | null>(null);
  const [health, setHealth] = useState<{ data: ApiHealth | null; ok: boolean } | null>(null);
  const [opsLoading, setOpsLoading] = useState(false);
  const [csvBusy, setCsvBusy] = useState(false);
  // adm-08: console wiring for the overdue-subscription lifecycle.
  const [dunningBusy, setDunningBusy] = useState(false);
  const [dunningResult, setDunningResult] = useState<{ dunning: number; suspended: number; at: string } | null>(null);
  const [confirmReq, setConfirmReq] = useState<{ message: string; resolve: (ok: boolean) => void } | null>(null);
  const [promptReq, setPromptReq] = useState<{
    message: string;
    defaultValue: string;
    resolve: (value: string | null) => void;
  } | null>(null);
  // adm-10: plan CRUD editor modal (null plan = create).
  const [planEditor, setPlanEditor] = useState<{ plan: Plan | null } | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('cm-theme', dark ? 'dark' : 'light');
  }, [dark]);

  // adm-03: an unrecoverable 401 (refresh rejected) re-auths — the shell
  // flips back to the login card instead of a dead 15-minute session.
  useEffect(() => {
    setSessionExpiredHandler(() => {
      setHasToken(false);
      setShowLogin(true);
      setError('Your session expired — please sign in again.');
    });
    return () => setSessionExpiredHandler(null);
  }, []);

  // Promise-based confirm/prompt backed by the in-app modals above.
  const askConfirm = useCallback((message: string) => {
    return new Promise<boolean>((resolve) => setConfirmReq({ message, resolve }));
  }, []);
  const askPrompt = useCallback((message: string, defaultValue = '') => {
    return new Promise<string | null>((resolve) => setPromptReq({ message, defaultValue, resolve }));
  }, []);

  // PERF-023: a single shared outbox loader. refresh() and the Ops tab join
  // the same in-flight request instead of issuing two concurrent
  // /admin/outbox calls when Refresh is clicked on the Ops tab.
  const outboxReq = useRef<Promise<OutboxData | null> | null>(null);
  const loadOutbox = useCallback((): Promise<OutboxData | null> => {
    if (!outboxReq.current) {
      outboxReq.current = (api('/admin/outbox') as Promise<OutboxData>)
        .then((data) => {
          setOutboxError('');
          return data;
        })
        .catch(() => {
          // adm-13: the Outbox/Ops tabs get an inline error + Retry instead
          // of an indefinite "Loading…".
          setOutboxError('Could not load outbox events.');
          return null;
        })
        .finally(() => {
          outboxReq.current = null;
        });
    }
    return outboxReq.current;
  }, []);

  // adm-09: /admin/shops query string from the active filters.
  const buildShopsPath = useCallback(
    (cursor?: string | null) => {
      const p = new URLSearchParams();
      if (shopQuery.trim()) p.set('q', shopQuery.trim());
      if (shopStatus) p.set('status', shopStatus);
      if (shopPlan) p.set('plan', shopPlan);
      if (shopStatus === 'deleted') p.set('include_deleted', 'true');
      p.set('limit', '25');
      if (cursor) p.set('cursor', cursor);
      return '/admin/shops?' + p.toString();
    },
    [shopQuery, shopStatus, shopPlan]
  );

  // adm-15: /admin/audit-log query string from the applied filters.
  const buildAuditPath = useCallback(
    (cursor?: string | null, format?: 'json' | 'csv') => {
      const p = new URLSearchParams();
      p.set('limit', '25');
      if (auditFilters.action.trim()) p.set('action', auditFilters.action.trim());
      if (auditFilters.actor.trim()) p.set('actor', auditFilters.actor.trim());
      if (auditFilters.tenant.trim()) p.set('tenant_id', auditFilters.tenant.trim());
      const from = dateInputToIso(auditFilters.from, false);
      const to = dateInputToIso(auditFilters.to, true);
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      if (format) p.set('format', format);
      if (cursor) p.set('cursor', cursor);
      return '/admin/audit-log?' + p.toString();
    },
    [auditFilters]
  );

  const refresh = useCallback(async () => {
    // adm-13: track the list load so empty states only render once settled.
    setListLoading(true);
    try {
      // PERF-023: independent reads fire together; per-call error isolation is
      // preserved by allSettled. A failed shops call no longer skips plans/
      // audit-log, and the first failure still lands in the error banner.
      const [shopsR, plansR, auditR] = await Promise.allSettled([
        api(buildShopsPath()) as Promise<ShopListResponse>,
        // adm-10: the ADMIN catalogue — inactive plans are visible and
        // editable; the public /plans stays active-only for subscribers.
        api('/admin/plans') as Promise<Plan[]>,
        api(buildAuditPath()) as Promise<AuditListResponse>
      ]);
      if (shopsR.status === 'fulfilled') {
        setShops(shopsR.value.data);
        setShopMeta(shopsR.value.meta);
      }
      if (plansR.status === 'fulfilled') setPlans(plansR.value);
      if (auditR.status === 'fulfilled') {
        setAudit(auditR.value.data);
        setAuditMeta(auditR.value.meta);
      }
      const failed = [shopsR, plansR, auditR].find((r): r is PromiseRejectedResult => r.status === 'rejected');
      setError(failed ? (failed.reason instanceof Error ? failed.reason.message : String(failed.reason)) : '');
      // Outbox metrics are best-effort (endpoint ships with migration 021).
      const nextOutbox = await loadOutbox();
      if (nextOutbox) setOutbox(nextOutbox);
      // adm-09: KPI cards read the SQL aggregate; best-effort so a KPI hiccup
      // never blocks the shops list (or pollutes the error banner).
      try {
        setKpis((await api('/admin/kpis')) as PlatformKpis);
      } catch {
        /* KPI card renders '—' */
      }
    } finally {
      setListLoading(false);
    }
  }, [buildShopsPath, buildAuditPath, loadOutbox]);

  // Initial data load — fetch-on-mount pattern.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on mount
    void refresh();
  }, [refresh]);

  // adm-09: debounce the shops search (~300ms) so each keystroke does not
  // re-query; applying a status/plan tab resets the search page immediately.
  useEffect(() => {
    const t = window.setTimeout(() => setShopQuery(shopSearch), 300);
    return () => window.clearTimeout(t);
  }, [shopSearch]);

  // adm-09: append the next keyset page (Load more).
  const loadMoreShops = async () => {
    const cursor = shopMeta.next_cursor;
    if (!cursor || shopsLoadingMore) return;
    setShopsLoadingMore(true);
    try {
      const res = (await api(buildShopsPath(cursor))) as ShopListResponse;
      setShops((prev) => [...prev, ...res.data]);
      setShopMeta(res.meta);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setShopsLoadingMore(false);
    }
  };

  // adm-15: apply the audit filter inputs (reset to page 1 via refresh()).
  const applyAuditFilters = () => {
    setAuditFilters({
      action: auditActionInput,
      actor: auditActorInput,
      tenant: auditTenantInput,
      from: auditFromInput,
      to: auditToInput
    });
  };

  const clearAuditFilters = () => {
    setAuditActionInput('');
    setAuditActorInput('');
    setAuditTenantInput('');
    setAuditFromInput('');
    setAuditToInput('');
    setAuditFilters({ action: '', actor: '', tenant: '', from: '', to: '' });
  };

  const loadMoreAudit = async () => {
    const cursor = auditMeta.next_cursor;
    if (!cursor || auditLoadingMore) return;
    setAuditLoadingMore(true);
    try {
      const res = (await api(buildAuditPath(cursor))) as AuditListResponse;
      setAudit((prev) => [...prev, ...res.data]);
      setAuditMeta(res.meta);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAuditLoadingMore(false);
    }
  };

  // Users tab — debounced search (~300ms) or Enter applies immediately; both reset to page 1.
  useEffect(() => {
    const t = window.setTimeout(() => {
      setUserQuery(userInput);
      setUserPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [userInput]);

  const applyUserSearch = () => {
    setUserQuery(userInput);
    setUserPage(1);
  };

  const loadUsers = useCallback(async () => {
    setUsersLoading(true);
    try {
      const qs = '?search=' + encodeURIComponent(userQuery) + '&page=' + userPage + '&page_size=20';
      const res = (await api('/admin/users' + qs)) as AdminUsersResponse;
      setUsers(res.data);
      setUsersMeta(res.meta);
      setError('');
    } catch (e) {
      setUsers(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setUsersLoading(false);
    }
  }, [userQuery, userPage]);

  useEffect(() => {
    if (tab === 'users') {
      // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on tab switch
      void loadUsers();
    }
  }, [tab, loadUsers]);

  // Reports tab — filters refetch automatically (loadReports depends on them) and reset to page 1.
  const loadReports = useCallback(async () => {
    setReportsLoading(true);
    try {
      const params = new URLSearchParams();
      if (reportKind) params.set('kind', reportKind);
      if (reportStatus) params.set('status', reportStatus);
      params.set('page', String(reportPage));
      params.set('page_size', '20');
      const res = (await api('/admin/reports?' + params.toString())) as AdminReportsResponse;
      setReports(res.data);
      setReportsMeta(res.meta);
      setError('');
    } catch (e) {
      setReports(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportsLoading(false);
    }
  }, [reportKind, reportStatus, reportPage]);

  useEffect(() => {
    if (tab === 'reports') {
      // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on tab switch
      void loadReports();
    }
  }, [tab, loadReports]);

  const onKindFilter = (value: string) => {
    setReportKind(value as AdminReport['kind'] | '');
    setReportPage(1);
  };

  const onStatusFilter = (value: string) => {
    setReportStatus(value as AdminReport['status'] | '');
    setReportPage(1);
  };

  const loadSettings = useCallback(async () => {
    setSettingsLoading(true);
    try {
      setSettings((await api('/admin/platform/settings')) as PlatformSetting[]);
      setError('');
    } catch (e) {
      setSettings(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'settings') {
      // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on tab switch
      void loadSettings();
    }
  }, [tab, loadSettings]);

  // Ops tab — loads KPIs, outbox and health on switch and on Refresh. The
  // outbox read goes through the shared loader (PERF-023): Refresh while on
  // this tab joins refresh()'s in-flight request instead of doubling it.
  const loadOps = useCallback(async () => {
    setOpsLoading(true);
    try {
      setKpis((await api('/admin/kpis')) as PlatformKpis);
      setError('');
    } catch (e) {
      setKpis(null);
      setError(e instanceof Error ? e.message : String(e));
    }
    const nextOutbox = await loadOutbox();
    if (nextOutbox) setOutbox(nextOutbox);
    // API health is best-effort: a degraded DB should render as a badge, not a hard error.
    try {
      const res = await fetch(API + '/health');
      const h = (await res.json()) as ApiHealth;
      setHealth({ data: h, ok: res.ok });
    } catch {
      setHealth({ data: null, ok: false });
    }
    setOpsLoading(false);
  }, [loadOutbox]);

  useEffect(() => {
    if (tab === 'ops') {
      // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on tab switch
      void loadOps();
    }
  }, [tab, loadOps]);

  const setUserStatus = async (user: AdminUser, status: 'active' | 'blocked') => {
    const verb = status === 'blocked' ? 'Block' : 'Unblock';
    if (!(await askConfirm(verb + ' user ' + (user.name || user.phone) + ' (' + user.phone + ')?'))) return;
    try {
      await api('/admin/users/' + user.id + '/status', 'POST', { status });
      setError('');
      await loadUsers();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const actOnReport = async (report: AdminReport, action: 'resolve' | 'dismiss') => {
    const verb = action === 'resolve' ? 'Resolve' : 'Dismiss';
    if (!(await askConfirm(verb + ' this report?'))) return;
    const note = await askPrompt(verb + ' this report — resolution note (optional):');
    // Cancelling the prompt returns null — abort instead of acting without a note.
    if (note === null) return;
    try {
      await api('/admin/reports/' + report.id + '/resolve', 'POST', {
        action,
        resolution: note.trim() || undefined
      });
      setError('');
      await loadReports();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // ---- adm-16: case detail + remedies + moderation + bulk ----

  const openReportDetail = async (id: string) => {
    setReportDetail(null);
    setReportDetailLoading(true);
    try {
      setReportDetail((await api('/admin/reports/' + id)) as ReportDetail);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportDetailLoading(false);
    }
  };

  const reloadAfterAction = async () => {
    await loadReports();
    if (reportDetail) await openReportDetail(reportDetail.id);
  };

  const ruleOnReport = async (ruling: 'ruled_buyer' | 'ruled_shop') => {
    const d = reportDetail;
    if (!d) return;
    const note = await askPrompt('Ruling note (recorded with the case):');
    if (note === null) return;
    setReportBusy(d.id);
    try {
      await api('/admin/reports/' + d.id + '/resolve', 'POST', { action: 'resolve', ruling, resolution: note.trim() || undefined });
      setError('');
      await reloadAfterAction();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportBusy(null);
    }
  };

  const remedyOnReport = async (action: 'refund' | 'cancel') => {
    const d = reportDetail;
    if (!d) return;
    let body: { action: 'refund' | 'cancel'; amount_paisa?: number; note?: string };
    if (action === 'refund') {
      const paid = d.target?.order?.paidPaisa ?? 0;
      const raw = await askPrompt('Refund amount (PKR):', (paid / 100).toFixed(2));
      if (raw === null) return;
      const rupees = Number(raw.trim());
      if (!Number.isFinite(rupees) || rupees <= 0) {
        setError('Enter a positive refund amount.');
        return;
      }
      const amountPaisa = Math.round(rupees * 100);
      if (amountPaisa > paid) {
        setError('Refund cannot exceed the collected amount (Rs ' + (paid / 100).toFixed(2) + ').');
        return;
      }
      if (!(await askConfirm('Refund Rs ' + rupees.toFixed(2) + ' for order ' + (d.target?.order?.number ?? '') + '?'))) return;
      body = { action, amount_paisa: amountPaisa, note: 'Admin dispute refund' };
    } else {
      if (!(await askConfirm('Cancel order ' + (d.target?.order?.number ?? '') + ' and restore its stock?'))) return;
      body = { action, note: 'Cancelled via dispute case' };
    }
    setReportBusy(d.id);
    try {
      await api('/admin/reports/' + d.id + '/remedy', 'POST', body);
      setError('');
      await reloadAfterAction();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportBusy(null);
    }
  };

  const moderateOnReport = async (action: 'approve' | 'remove' | 'ban') => {
    const d = reportDetail;
    if (!d) return;
    const verb = action === 'approve' ? 'Approve' : action === 'remove' ? 'Remove' : 'Ban';
    const warning =
      action === 'ban'
        ? ' Banning suspends the shop and blocks the owner account.'
        : action === 'remove'
          ? ' The reported content will be taken down (product archived / shop suspended).'
          : '';
    if (!(await askConfirm(verb + ' this report?' + warning))) return;
    setReportBusy(d.id);
    try {
      await api('/admin/reports/' + d.id + '/moderate', 'POST', { action, note: verb + ' — content moderation' });
      setError('');
      await reloadAfterAction();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportBusy(null);
    }
  };

  const bulkActOnReports = async (action: 'resolve' | 'dismiss') => {
    const ids = [...reportSelection];
    if (ids.length === 0) return;
    const verb = action === 'resolve' ? 'Resolve' : 'Dismiss';
    if (!(await askConfirm(verb + ' ' + ids.length + ' selected report(s)?'))) return;
    const note = await askPrompt(verb + ' note for the batch (optional):');
    if (note === null) return;
    setReportBusy('bulk');
    try {
      const res = (await api('/admin/reports/bulk', 'POST', { ids, action, resolution: note.trim() || undefined })) as {
        results: { id: string; ok: boolean; code?: string }[];
      };
      const failed = res.results.filter((r) => !r.ok);
      setError(failed.length > 0 ? failed.length + ' report(s) skipped (' + [...new Set(failed.map((f) => f.code))].join(', ') + ')' : '');
      setReportSelection(new Set());
      setReportDetail(null);
      await loadReports();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReportBusy(null);
    }
  };

  const saveSetting = async () => {
    const key = settingKey.trim();
    if (!key) {
      setError('Setting key is required.');
      return;
    }
    if (!settingValue) {
      setError('Setting value is required.');
      return;
    }
    setSettingSaving(true);
    try {
      await api('/admin/platform/settings', 'PATCH', { key, value: settingValue });
      setSettingValue('');
      setError('');
      await loadSettings();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSettingSaving(false);
    }
  };

  // adm-19: typed control save (boolean toggle / integer or string input).
  const saveTypedSetting = async (key: string, value: string) => {
    setSettingBusyKey(key);
    try {
      await api('/admin/platform/settings', 'PATCH', { key, value });
      setSettingDrafts((d) => ({ ...d, [key]: '' }));
      setError('');
      await loadSettings();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSettingBusyKey(null);
    }
  };

  // adm-14: lifecycle actions are confirmed (naming the shop and the
  // consequence), a suspension reason is REQUIRED, and the in-flight action
  // disables every other action button (single-flight via shopBusy).
  const act = async (id: string, action: 'approve' | 'suspend' | 'reactivate', name: string) => {
    const verb = action === 'approve' ? 'Approve' : action === 'suspend' ? 'Suspend' : 'Reactivate';
    if (
      !(await askConfirm(
        verb +
          ' shop "' +
          name +
          '"?' +
          (action === 'approve'
            ? ' The shop goes live immediately.'
            : action === 'reactivate'
              ? ' The shop becomes live again.'
              : '')
      ))
    ) {
      return;
    }
    setShopBusy(id);
    try {
      let body: unknown;
      if (action === 'suspend') {
        const rawReason = await askPrompt('Suspension reason (recorded in the audit log):');
        // F-41: cancelling the prompt returns null — abort instead of suspending the shop!
        if (rawReason === null) return;
        // adm-14 review fix: an empty reason is rejected — the audit log must
        // record WHY a shop was suspended.
        const reason = rawReason.trim();
        if (!reason) {
          setError('A suspension reason is required.');
          return;
        }
        body = { reason };
      }
      await api('/admin/shops/' + id + '/' + action, 'POST', body);
      await refresh();
      // adm-25: keep the open workspace in sync with lifecycle actions.
      if (workspace && workspace.shop.id === id) void loadShopDetail(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setShopBusy(null);
    }
  };

  const loadShopDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    try {
      setShopDetail((await api('/admin/shops/' + id)) as AdminShopDetail);
      setError('');
    } catch (e) {
      setShopDetail(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDetailLoading(false);
    }
  }, []);

  // adm-25: the workspace IS the support view — the reason prompt and the
  // audited support-session mint (BR-03, admin.support_session) happen once
  // here (the audit record is the value; the returned one-time code is
  // deliberately discarded — adm-06). Deep-link clicks re-mint per tab.
  const openWorkspace = async (shop: Shop) => {
    const reason = await askPrompt('Reason for support access (recorded in the audit log):');
    if (!reason) return;
    try {
      const res = (await api('/admin/shops/' + shop.id + '/support-session', 'POST', { reason })) as {
        code: string;
        expires_in: number;
      };
      setWorkspace({ shop, reason, session: { expires_in: res.expires_in } });
      setShopDetail(null);
      void loadShopDetail(shop.id);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const closeWorkspace = () => {
    setWorkspace(null);
    setShopDetail(null);
  };

  // adm-06: every dashboard deep link re-mints (re-audits) a fresh
  // single-use support code; the scoped token never enters the console DOM.
  const openDashboardTab = async (shop: Shop, tab: string) => {
    try {
      const res = (await api('/admin/shops/' + shop.id + '/support-session', 'POST', { reason: workspace?.reason ?? 'support access' })) as {
        code: string;
        expires_in: number;
      };
      window.open(
        DASHBOARD_URL +
          '/?support_code=' +
          encodeURIComponent(res.code) +
          '&shop=' +
          encodeURIComponent(shop.slug) +
          '&tab=' +
          tab,
        '_blank',
        'noopener,noreferrer'
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // adm-12: the subscribe flow runs through a form modal (plan select of
  // ACTIVE plans + cycle select + required cancellation reason when an
  // effective subscription is being replaced). The server error keeps the
  // modal open.
  const saveSubscribe = async (
    shop: Shop,
    body: { plan_id: string; cycle: 'monthly' | 'yearly'; reason?: string }
  ): Promise<string | null> => {
    try {
      await api('/admin/shops/' + shop.id + '/subscribe', 'POST', body);
      setSubscribeModal(null);
      await refresh();
      // adm-25: keep the open workspace in sync with subscription changes.
      if (workspace && workspace.shop.id === shop.id) void loadShopDetail(shop.id);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };

  // adm-12: explicit settings clear — an empty value stays DISTINCT from an
  // unset key, so a confirmation names the consequence before the PATCH.
  const clearSetting = async (s: PlatformSetting) => {
    if (!(await askConfirm('Clear setting "' + s.key + '"? Consumers may read an empty value as unset.'))) return;
    try {
      await api('/admin/platform/settings', 'PATCH', { key: s.key, value: '' });
      setError('');
      await loadSettings();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // dash-08: verify a shop's captured payment and activate the pending plan.
  // (Payment detail display, incl. the payment_ref, is deferred to item 2.3.)
  const verifySubscription = async (id: string) => {
    try {
      await api('/admin/shops/' + id + '/subscription/verify', 'POST');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // adm-10: create/update a plan; the modal stays open on failure and shows
  // the server's ApiError message (RFC 7807 body already surfaced by api()).
  const savePlan = async (plan: Plan | null, body: Record<string, unknown>): Promise<string | null> => {
    try {
      // dash-10 review fix: ids are UUIDs from the API, but encode them like
      // every other path segment (defense-in-depth against URL injection).
      if (plan) await api('/admin/plans/' + encodeURIComponent(plan.id), 'PATCH', body);
      else await api('/admin/plans', 'POST', body);
      setPlanEditor(null);
      await refresh();
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };

  const togglePlanActive = async (p: Plan) => {
    const ok = await askConfirm(
      p.active
        ? `Deactivate "${p.name}"? It disappears from the public catalogue and cannot be chosen for new subscriptions.`
        : `Reactivate "${p.name}"? It becomes available for new subscriptions.`
    );
    if (!ok) return;
    try {
      await api('/admin/plans/' + encodeURIComponent(p.id), 'PATCH', { active: !p.active });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // adm-08: on-demand dunning pass from the console.
  const runDunning = async () => {
    if (
      !(await askConfirm(
        'Run the overdue-subscription pass now? Overdue trial/active subscriptions move to dunning; 3+ day overdue dunning subscriptions are suspended.'
      ))
    ) {
      return;
    }
    setDunningBusy(true);
    try {
      const res = (await api('/admin/billing/run-dunning', 'POST')) as { dunning: number; suspended: number };
      setDunningResult({ ...res, at: new Date().toISOString() });
      setError('');
      await refresh(); // subscription statuses may have changed
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDunningBusy(false);
    }
  };

  const cancelSubscription = async (s: Shop) => {
    if (!(await askConfirm('Cancel the ' + s.planName + ' subscription for ' + s.name + '? This ends the subscription immediately.'))) {
      return;
    }
    const reason = await askPrompt('Cancellation reason (recorded in the audit log):');
    if (reason === null) return; // prompt cancelled — abort
    try {
      await api('/admin/shops/' + s.id + '/subscription/cancel', 'POST', { reason: reason.trim() || undefined });
      setError('');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const retryOutbox = async (id: string) => {
    try {
      await api('/admin/outbox/' + id + '/retry', 'POST');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // F-E16: authenticated blob download of the audit log CSV attachment.
  const exportAuditCsv = async () => {
    setCsvBusy(true);
    setError('');
    try {
      // adm-15: the export honours the currently applied filters.
      const res = await fetch(API + buildAuditPath(null, 'csv'), {
        method: 'GET',
        headers: buildAdminHeaders()
      });
      if (!res.ok) {
        let detail = 'HTTP ' + res.status;
        try {
          const j = (await res.json()) as { message?: string };
          if (j.message) detail = j.message;
        } catch {
          /* non-JSON error body */
        }
        throw new Error(detail);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'audit-log.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCsvBusy(false);
    }
  };

  const requestAdminOtp = async () => {
    setError('');
    try {
      const r = (await api('/auth/otp/request', 'POST', { phone: loginPhone, purpose: 'login' })) as { devCode?: string };
      if (r.devCode) {
        setDevOtpHint(r.devCode);
        setLoginOtp(r.devCode);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const verifyAdminOtp = async () => {
    setError('');
    setEnrollMsg('');
    try {
      const r = (await api('/auth/otp/verify', 'POST', {
        phone: loginPhone,
        purpose: 'login',
        code: loginOtp,
        totp: loginTotp.trim() || undefined
      })) as { accessToken?: string; access_token?: string; refreshToken?: string; refresh_token?: string };
      const tok = r.accessToken ?? r.access_token;
      if (tok) {
        // adm-03: persist the rotating refresh token too, so the 15-minute
        // admin TTL no longer forces a full re-login every quarter hour.
        saveAdminSession(tok, r.refreshToken ?? r.refresh_token ?? null);
        setHasToken(true);
        setShowLogin(false);
        setDevOtpHint('');
        await refresh();
      }
    } catch (e) {
      // ADM-01: platform admins must enroll TOTP before the first full
      // sign-in. The 403 body carries enroll_token + expires_in (preserved
      // by the API ProblemFilter). The login OTP was consumed, so the flow
      // asks for a fresh OTP after enrollment completes.
      let code = '';
      let enrollToken = '';
      if (e instanceof ApiError) {
        code = e.code ?? '';
        enrollToken =
          e.body && typeof e.body === 'object' && typeof (e.body as Record<string, unknown>).enroll_token === 'string'
            ? String((e.body as Record<string, unknown>).enroll_token)
            : '';
      }
      if (code === 'TOTP_ENROLL_REQUIRED' && enrollToken) {
        setTotpEnroll({ token: enrollToken, phone: loginPhone });
        void startAdminEnroll(enrollToken);
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    }
  };

  const startAdminEnroll = async (token: string) => {
    setEnrollMsg('');
    try {
      const r = (await api('/auth/2fa/enroll', 'POST', { phone: loginPhone }, token)) as {
        secret: string;
        otpauth_url: string;
      };
      setTotpEnroll((s) => (s ? { ...s, secret: r.secret, otpauthUrl: r.otpauth_url } : s));
      setEnrollMsg('Add this secret to your authenticator app, then confirm the 6-digit code below.');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const confirmAdminEnroll = async () => {
    if (!totpEnroll) return;
    setEnrollMsg('');
    try {
      await api('/auth/2fa/verify', 'POST', { phone: totpEnroll.phone, code: enrollCode }, totpEnroll.token);
      setTotpEnroll(null);
      setEnrollCode('');
      setLoginOtp('');
      setLoginTotp('');
      setEnrollMsg('TOTP enrolled. Request a fresh OTP and sign in with your OTP + TOTP code.');
    } catch (e) {
      setEnrollMsg(e instanceof Error ? e.message : String(e));
    }
  };

  const logoutAdmin = () => {
    // adm-03: revoke the refresh token server-side (best effort) and clear
    // both tokens so the next boot lands on the login screen.
    void logoutAdminSession();
    setHasToken(false);
    void refresh();
  };

  const totalPages = Math.max(1, Math.ceil(usersMeta.total / usersMeta.page_size));
  const reportTotalPages = Math.max(1, Math.ceil(reportsMeta.total / reportsMeta.page_size));
  const blockedOnPage = users ? users.filter((u) => u.status === 'blocked').length : 0;
  // adm-09: platform KPI cards read /admin/kpis (SQL aggregate) instead of
  // client-side math over the (now paginated) shops page.
  const mrrPaisa = kpis?.mrr_paisa ?? null;

  return (
    <>
      <div className="shell">
      <aside className="sidebar">
        <div className="sbrand"><span className="mark">C</span> ClothMarket · Admin</div>
        {/* adm-21: a nav landmark names the section list; aria-current marks
            the active tab for assistive tech (the CSS class stays visual). */}
        <nav aria-label="Admin sections" className="side-links">
          <button className={'side-link' + (tab === 'shops' ? ' active' : '')} aria-current={tab === 'shops' ? 'page' : undefined} onClick={() => setTab('shops')}>⌂ Shops</button>
          <button className={'side-link' + (tab === 'billing' ? ' active' : '')} aria-current={tab === 'billing' ? 'page' : undefined} onClick={() => setTab('billing')}>💳 Billing</button>
          <button className={'side-link' + (tab === 'outbox' ? ' active' : '')} aria-current={tab === 'outbox' ? 'page' : undefined} onClick={() => { setTab('outbox'); void refresh(); }}>📤 Outbox</button>
          <button className={'side-link' + (tab === 'users' ? ' active' : '')} aria-current={tab === 'users' ? 'page' : undefined} onClick={() => setTab('users')}>👥 Users</button>
          <button className={'side-link' + (tab === 'reports' ? ' active' : '')} aria-current={tab === 'reports' ? 'page' : undefined} onClick={() => setTab('reports')}>⚖️ Reports</button>
          <button className={'side-link' + (tab === 'ops' ? ' active' : '')} aria-current={tab === 'ops' ? 'page' : undefined} onClick={() => setTab('ops')}>📈 Ops</button>
          <button className={'side-link' + (tab === 'settings' ? ' active' : '')} aria-current={tab === 'settings' ? 'page' : undefined} onClick={() => setTab('settings')}>⚙️ Settings</button>
        </nav>
        <div className="side-foot">
          <button className="side-link" onClick={() => setDark(!dark)}>
            {dark ? '☀️ Light mode' : '🌙 Dark mode'}
          </button>
          <button className="side-link" onClick={() => (hasToken ? logoutAdmin() : setShowLogin(!showLogin))}>
            {hasToken ? '🚪 Sign out (JWT)' : '🔑 Sign in (JWT + 2FA)'}
          </button>
          <div className="notice info">
            <span>🔒</span>
            <span className="small"><b>Platform owner</b><br/>{hasToken ? 'Authenticated via JWT' : 'JWT + 2FA enforced'}</span>
          </div>
          <div className="row2 side-user">
            <span className="avatar">O</span>
            <span><b className="side-name">Osman (owner)</b><span className="small">ClothMarket HQ</span></span>
          </div>
        </div>
      </aside>
      <main className="content">
        <div className="page-head">
          <h2>{tab === 'shops' ? (workspace ? 'Shop workspace — ' + workspace.shop.name : 'Shops') : tab === 'billing' ? 'Billing' : tab === 'outbox' ? 'Outbox' : tab === 'users' ? 'Users' : tab === 'reports' ? 'Reports' : tab === 'ops' ? 'Ops' : 'Settings'}</h2>
          <button className="btn ghost" onClick={() => { void refresh(); if (workspace) void loadShopDetail(workspace.shop.id); if (tab === 'users') void loadUsers(); if (tab === 'settings') void loadSettings(); if (tab === 'reports') void loadReports(); if (tab === 'ops') void loadOps(); }}>Refresh</button>
        </div>
        {error && <p className="error" role="alert">API error: {error}</p>}
        {showLogin && (
          <div className="card" style={{ marginBottom: 16 }}>
            <h3>Admin OTP + 2FA Sign In</h3>
            <div className="search-row" style={{ marginTop: 8 }}>
              <input aria-label="Admin phone" placeholder="Admin phone" value={loginPhone} onChange={(e) => setLoginPhone(e.target.value)} />
              <button className="btn small" onClick={() => void requestAdminOtp()}>Request OTP</button>
              <input aria-label="6-digit OTP" placeholder="6-digit OTP" value={loginOtp} onChange={(e) => setLoginOtp(e.target.value)} />
              <input aria-label="TOTP 2FA code" placeholder="TOTP 2FA code" value={loginTotp} onChange={(e) => setLoginTotp(e.target.value)} />
              <button className="btn small" disabled={!loginOtp} onClick={() => void verifyAdminOtp()}>Verify & Sign In</button>
            </div>
            {devOtpHint && <p className="small muted">Dev OTP code: <code>{devOtpHint}</code></p>}
            {totpEnroll && (
              <div className="card" style={{ marginTop: 12, marginBottom: 0 }}>
                <h4>Enroll TOTP (required for platform admin)</h4>
                {totpEnroll.secret && (
                  <>
                    <p className="small muted">Add this secret to your authenticator app:</p>
                    <p className="small"><code>{totpEnroll.secret}</code></p>
                    <p className="small muted" style={{ wordBreak: 'break-all' }}><code>{totpEnroll.otpauthUrl}</code></p>
                    <div className="search-row" style={{ marginTop: 8 }}>
                      <input
                        aria-label="6-digit authenticator code"
                        placeholder="6-digit authenticator code"
                        value={enrollCode}
                        onChange={(e) => setEnrollCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      />
                      <button className="btn small" disabled={enrollCode.length !== 6} onClick={() => void confirmAdminEnroll()}>
                        Confirm enrollment
                      </button>
                    </div>
                  </>
                )}
                {enrollMsg && <p className="small muted">{enrollMsg}</p>}
              </div>
            )}
          </div>
        )}
        {tab === 'billing' && (
        <>
          <div className="kpis">
            <div className="kpi-card"><span className="label">Plans active</span><span className="num">{plans.filter((p) => p.active).length}</span></div>
            <div className="kpi-card"><span className="label">Plans inactive</span><span className={'num' + (plans.some((p) => !p.active) ? ' warn' : '')}>{plans.filter((p) => !p.active).length}{plans.some((p) => !p.active) && <span className="sr-only"> (warning)</span>}</span></div>
            <div className="kpi-card"><span className="label">Subscribed shops</span><span className="num">{kpis ? kpis.active_subscriptions : '—'}</span></div>
            <div className="kpi-card"><span className="label">Subscription MRR</span><span className="num">{mrrPaisa !== null ? 'Rs ' + Math.round(mrrPaisa / 100) : '—'}</span></div>
          </div>
          <div className="row2" style={{ marginBottom: 10 }}>
            <h2 style={{ margin: 0 }}>Plans</h2>
            <button className="btn small" onClick={() => setPlanEditor({ plan: null })}>New plan</button>
          </div>
          {listLoading && <p className="muted" role="status">Loading plans…</p>}
          {!listLoading && plans.length === 0 && <p className="muted">No plans yet.</p>}
          {!listLoading && plans.length > 0 && (
          <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Plan</th><th>Monthly</th><th>Yearly</th><th>Commission</th><th>Limits</th><th>Status</th><th>Action</th></tr>
            </thead>
            <tbody>
              {plans.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td>Rs {p.monthlyPricePaisa / 100}</td>
                  <td>Rs {p.yearlyPricePaisa / 100}</td>
                  <td>{(p.commissionBps / 100).toFixed(2)}%</td>
                  <td className="small">{p.limits?.products ?? 0} products / {p.limits?.staff ?? 0} staff</td>
                  <td><span className={'badge ' + (p.active ? 'ok' : 'warn')}>{p.active ? 'active' : 'inactive'}</span></td>
                  <td>
                    <button className="btn small ghost" onClick={() => setPlanEditor({ plan: p })}>Edit</button>
                    <button className="btn small ghost" onClick={() => void togglePlanActive(p)}>{p.active ? 'Deactivate' : 'Activate'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          )}
          <h2>Dunning</h2>
          <div className="row2" style={{ marginBottom: 16 }}>
            <button className="btn small" disabled={dunningBusy} onClick={() => void runDunning()}>
              {dunningBusy ? 'Running…' : 'Run dunning pass'}
            </button>
            {dunningResult && (
              <span className="small muted">
                Last run {new Date(dunningResult.at).toLocaleString()}: {dunningResult.dunning} → dunning,{' '}
                {dunningResult.suspended} → suspended
              </span>
            )}
          </div>
          <h2>Shop subscriptions</h2>
          {!listLoading && shops.length === 0 && <p className="muted">No shops yet.</p>}
          {!listLoading && shops.length > 0 && (
          <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Shop</th><th>Current plan</th><th>Cycle</th><th>Status</th><th>Renewal</th><th>Action</th></tr>
            </thead>
            <tbody>
              {shops.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td>{s.planName}</td>
                  <td>{s.subscriptionCycle ?? '—'}</td>
                  <td>
                    {s.subscriptionStatus ? (
                      <span
                        className={
                          'badge ' +
                          (s.subscriptionStatus === 'active'
                            ? 'ok'
                            : s.subscriptionStatus === 'cancelled'
                              ? 'muted'
                              : 'warn')
                        }
                      >
                        {s.subscriptionStatus}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>{s.subscriptionPeriodEnd ? new Date(s.subscriptionPeriodEnd).toLocaleDateString() : '—'}</td>
                  <td>
                    <button className="btn small" disabled={shopBusy !== null} onClick={() => setSubscribeModal({ shop: s })}>Subscribe / change plan</button>{' '}
                    {s.subscriptionStatus === 'pending_payment' && (
                      <button className="btn small" style={{ marginLeft: 6 }} disabled={shopBusy !== null} onClick={() => void verifySubscription(s.id)}>Verify payment</button>
                    )}{' '}
                    <button
                      className="btn small warn"
                      disabled={shopBusy !== null || !s.subscriptionStatus || !['active', 'trial', 'dunning'].includes(s.subscriptionStatus)}
                      onClick={() => void cancelSubscription(s)}
                    >
                      Cancel subscription
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          )}
        </>
      )}
        {tab === 'outbox' && (
        <>
          {outbox && outbox.stuck > 0 && (
            <div className="notice warn" style={{ marginBottom: 14 }}>
              <span>⚠</span>
              <span className="small">
                {outbox.stuck} event(s) stuck in <b>processing</b> for over 5 minutes — the worker may be down.
              </span>
            </div>
          )}
          <div className="kpis">
            {['pending', 'processing', 'done', 'failed'].map((st) => (
              <div className="kpi-card" key={st}>
                <span className="label">{st}</span>
                <span className={'num' + (st === 'failed' ? ' warn' : '')}>
                  {outbox?.stats.find((s) => s.status === st)?.n ?? 0}
                  {st === 'failed' && <span className="sr-only"> (warning)</span>}
                </span>
              </div>
            ))}
          </div>
          <h2>Recent events</h2>
          {!outbox && !outboxError && <p className="muted" role="status">Loading…</p>}
          {!outbox && outboxError && (
            <p className="error" role="alert">
              {outboxError}{' '}
              <button className="btn small ghost" onClick={() => { setOutboxError(''); void refresh(); }}>Retry</button>
            </p>
          )}
          {outbox && (
          <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Kind</th><th>Tenant</th><th>Status</th><th>Attempts</th><th>Last error</th><th>Created</th><th>Action</th></tr>
            </thead>
            <tbody>
              {outbox.recent.map((e) => (
                <tr key={e.id}>
                  <td>{e.kind}</td>
                  <td className="small">{e.tenantId ? e.tenantId.slice(0, 8) + '…' : '—'}</td>
                  <td>
                    <span className={'badge ' + (e.status === 'done' ? 'ok' : e.status === 'failed' ? 'warn' : e.status === 'processing' ? 'info' : '')}>
                      {e.status}
                    </span>
                  </td>
                  <td>{e.attempts}</td>
                  <td className="small">{e.lastError ?? '—'}</td>
                  <td className="small">{new Date(e.createdAt).toLocaleString()}</td>
                  <td>
                    {(e.status === 'failed' || e.status === 'dead' || e.status === 'processing') && (
                      <button className="btn small" onClick={() => void retryOutbox(e.id)}>Retry</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          )}
        </>
      )}
      {tab === 'users' && (
      <>
      <div className="kpis">
        <div className="kpi-card"><span className="label">Total users</span><span className="num">{usersMeta.total}</span></div>
        <div className="kpi-card"><span className="label">Page</span><span className="num">{usersMeta.page} / {totalPages}</span></div>
        <div className="kpi-card"><span className="label">Blocked on page</span><span className={'num' + (blockedOnPage > 0 ? ' warn' : '')}>{blockedOnPage}{blockedOnPage > 0 && <span className="sr-only"> (warning)</span>}</span></div>
      </div>
      <div className="search-row" style={{ marginBottom: 16 }}>
        <input
          aria-label="Search by name, phone or email"
          placeholder="Search by name, phone or email"
          value={userInput}
          onChange={(e) => setUserInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') applyUserSearch(); }}
        />
        <button className="btn small" onClick={applyUserSearch}>Search</button>
      </div>
      {usersLoading && <p className="muted" role="status">Loading…</p>}
      {!usersLoading && users && users.length === 0 && (
        <p className="muted">No users found{userQuery ? ' matching “' + userQuery + '”' : ''}.</p>
      )}
      {!usersLoading && users && users.length > 0 && (
      <div className="tablewrap">
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Phone</th>
            <th>Email</th>
            <th>Status</th>
            <th>Tenants</th>
            <th>Created</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>{u.name}</td>
              <td>{u.phone}</td>
              <td className="small">{u.email}</td>
              <td>
                <span className={'badge ' + (u.status === 'active' ? 'ok' : 'warn')}>{u.status}</span>
              </td>
              <td>
                {u.tenants.length === 0 && <span className="small">—</span>}
                {u.tenants.map((t) => (
                  <span className="badge info" key={t.tenantId} style={{ marginRight: 4 }}>{t.tenantName} · {t.role}</span>
                ))}
              </td>
              <td className="small">{new Date(u.createdAt).toLocaleDateString()}</td>
              <td>
                <button
                  className={'btn small' + (u.status === 'blocked' ? '' : ' warn')}
                  onClick={() => void setUserStatus(u, u.status === 'blocked' ? 'active' : 'blocked')}
                >
                  {u.status === 'blocked' ? 'Unblock' : 'Block'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      )}
      <div className="row2" style={{ marginBottom: 28 }}>
        <button className="btn small ghost" disabled={usersMeta.page <= 1} onClick={() => setUserPage(usersMeta.page - 1)}>
          ← Prev
        </button>
        <span className="small">
          Page {usersMeta.page} of {totalPages} · {usersMeta.total} user{usersMeta.total === 1 ? '' : 's'}
        </span>
        <button className="btn small ghost" disabled={usersMeta.page >= totalPages} onClick={() => setUserPage(usersMeta.page + 1)}>
          Next →
        </button>
      </div>
      </>
      )}
      {tab === 'reports' && (
      <>
      <div className="filters" style={{ marginBottom: 16 }}>
        <label>
          Kind{' '}
          <select value={reportKind} onChange={(e) => onKindFilter(e.target.value)}>
            <option value="">All</option>
            <option value="dispute">Dispute</option>
            <option value="content">Content</option>
          </select>
        </label>
        <label>
          Status{' '}
          <select value={reportStatus} onChange={(e) => onStatusFilter(e.target.value)}>
            <option value="">All</option>
            <option value="open">Open</option>
            <option value="resolved">Resolved</option>
            <option value="dismissed">Dismissed</option>
          </select>
        </label>
      </div>
      {/* adm-16: bulk bar + case-detail panel render even when the list is
          empty (review fix — they must not sit inside the length>0 branch). */}
      {reportSelection.size > 0 && (
        <div className="card" style={{ marginBottom: 12, padding: 12 }}>
          <strong className="small">{reportSelection.size} selected</strong>{' '}
          <button className="btn small" disabled={reportBusy !== null} onClick={() => void bulkActOnReports('resolve')}>Bulk resolve</button>{' '}
          <button className="btn small warn" disabled={reportBusy !== null} onClick={() => void bulkActOnReports('dismiss')}>Bulk dismiss</button>{' '}
          <button className="btn small ghost" onClick={() => setReportSelection(new Set())}>Clear</button>
          {reportBusy === 'bulk' && <span className="small muted">Working…</span>}
        </div>
      )}
      {reportDetailLoading && <p className="muted" role="status">Loading case…</p>}
      {!reportDetailLoading && reportDetail && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div className="row2" style={{ alignItems: 'center' }}>
            <h3>Case {reportDetail.id.slice(0, 8)} · {reportDetail.kind} · {reportDetail.targetType} #{reportDetail.targetId}</h3>
            <button className="btn small ghost" onClick={() => setReportDetail(null)}>Close</button>
          </div>
          <p className="small" style={{ margin: '0 0 8px' }}>
            Reporter: {reportDetail.reporterName || '—'}{reportDetail.reporterPhone ? ' (' + reportDetail.reporterPhone + ')' : ''}
            {' · '}Tenant: {reportDetail.tenantName || reportDetail.tenantId.slice(0, 8)}
          </p>
          <p className="small" style={{ margin: '0 0 8px' }}>“{reportDetail.reason}”</p>
          <p className="small" style={{ margin: '0 0 8px' }}>
            <span className={'badge ' + (reportDetail.status === 'open' ? 'warn' : reportDetail.status === 'resolved' ? 'ok' : 'muted')}>{reportDetail.status}</span>{' '}
            {reportDetail.outcome && <span className="badge info">{reportDetail.outcome}</span>}{' '}
            {reportDetail.remedyPaisa != null && <span className="small">refunded Rs {(reportDetail.remedyPaisa / 100).toFixed(2)}</span>}{' '}
            <span className="small" style={{ color: 'var(--muted)' }}>
              created {new Date(reportDetail.createdAt).toLocaleString()}
              {reportDetail.resolvedAt ? ' · resolved ' + new Date(reportDetail.resolvedAt).toLocaleString() + (reportDetail.resolvedByName ? ' by ' + reportDetail.resolvedByName : '') : ''}
            </span>
          </p>
          {reportDetail.resolution && <p className="small" style={{ margin: '0 0 8px' }}>Resolution: “{reportDetail.resolution}”</p>}
          {reportDetail.target?.order && <OrderCaseBlock order={reportDetail.target.order} />}
          {reportDetail.target?.product && (
            <div className="small">
              Product: {reportDetail.target.product.name} · status{' '}
              <span className={'badge ' + (reportDetail.target.product.status === 'active' ? 'ok' : 'muted')}>{reportDetail.target.product.status}</span>
              {' · '}variants: {reportDetail.target.product.variants.map((v) => v.sku + ' (Rs ' + (v.pricePaisa / 100).toFixed(0) + ', stock ' + v.stock + ')').join('; ')}
              {' · '}shop: {reportDetail.target.product.shop?.name ?? '—'}
            </div>
          )}
          {reportDetail.target?.shop && (
            <div className="small">
              Shop: {reportDetail.target.shop.name} (/{reportDetail.target.shop.slug}) · status{' '}
              <span className={'badge ' + (reportDetail.target.shop.status === 'approved' ? 'ok' : 'warn')}>{reportDetail.target.shop.status}</span>
              {reportDetail.target.shop.suspendedReason && <span style={{ color: 'var(--muted)' }}> — “{reportDetail.target.shop.suspendedReason}”</span>}
            </div>
          )}
          {reportDetail.history.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <h4 className="small">Case history</h4>
              <div className="tablewrap">
              <table>
                <thead><tr><th>At</th><th>Actor</th><th>Action</th><th>Reason</th></tr></thead>
                <tbody>
                  {reportDetail.history.map((h, i) => (
                    <tr key={i}>
                      <td className="small">{new Date(h.at).toLocaleString()}</td>
                      <td className="small">{h.actor ?? '—'}</td>
                      <td className="small">{h.action}</td>
                      <td className="small">{h.reason ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          )}
          {reportDetail.status === 'open' && (
            <div className="row2" style={{ marginTop: 12 }}>
              {reportDetail.kind === 'dispute' && (
                <>
                  <button className="btn small" disabled={reportBusy !== null} onClick={() => void actOnReport(reportDetail, 'resolve')}>Resolve</button>{' '}
                  <button className="btn small" disabled={reportBusy !== null} onClick={() => void ruleOnReport('ruled_buyer')}>Rule for buyer</button>{' '}
                  <button className="btn small" disabled={reportBusy !== null} onClick={() => void ruleOnReport('ruled_shop')}>Rule for shop</button>{' '}
                  <button className="btn small" disabled={reportBusy !== null} onClick={() => void remedyOnReport('refund')}>Refund</button>{' '}
                  <button className="btn small warn" disabled={reportBusy !== null} onClick={() => void remedyOnReport('cancel')}>Cancel order</button>{' '}
                </>
              )}
              {reportDetail.kind === 'content' && (
                <>
                  <button className="btn small" disabled={reportBusy !== null} onClick={() => void moderateOnReport('approve')}>Approve</button>{' '}
                  <button className="btn small warn" disabled={reportBusy !== null} onClick={() => void moderateOnReport('remove')}>Remove</button>{' '}
                  <button className="btn small warn" disabled={reportBusy !== null} onClick={() => void moderateOnReport('ban')}>Ban</button>{' '}
                </>
              )}
              <button className="btn small ghost" disabled={reportBusy !== null} onClick={() => void actOnReport(reportDetail, 'dismiss')}>Dismiss</button>
              {reportBusy === reportDetail.id && <span className="small muted">Working…</span>}
            </div>
          )}
        </div>
      )}
      {reportsLoading && <p className="muted" role="status">Loading…</p>}
      {!reportsLoading && reports && reports.length === 0 && (
        <p className="muted">No reports found{reportKind || reportStatus ? ' for the selected filters' : ''}.</p>
      )}
      {!reportsLoading && reports && reports.length > 0 && (
      <div className="tablewrap">
      <table>
        <thead>
          <tr>
            <th>
              <input
                type="checkbox"
                aria-label="Select all open reports"
                checked={reports.filter((r) => r.status === 'open').length > 0 && reports.filter((r) => r.status === 'open').every((r) => reportSelection.has(r.id))}
                onChange={(e) => {
                  const open = reports.filter((r) => r.status === 'open');
                  setReportSelection(e.target.checked ? new Set(open.map((r) => r.id)) : new Set());
                }}
              />
            </th>
            <th>Kind</th>
            <th>Target</th>
            <th>Tenant</th>
            <th>Reporter</th>
            <th>Reason</th>
            <th>Status</th>
            <th>Created</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {reports.map((r) => (
            <tr key={r.id} style={{ cursor: 'pointer' }} onClick={() => void openReportDetail(r.id)}>
              <td onClick={(e) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  aria-label={'Select report ' + r.id}
                  disabled={r.status !== 'open'}
                  checked={reportSelection.has(r.id)}
                  onChange={(e) => {
                    const next = new Set(reportSelection);
                    if (e.target.checked) next.add(r.id); else next.delete(r.id);
                    setReportSelection(next);
                  }}
                />
              </td>
              <td>
                <span className={'badge ' + (r.kind === 'dispute' ? 'warn' : 'info')}>{r.kind}</span>
              </td>
              <td className="small truncate" title={r.targetType + ' #' + r.targetId}>{r.targetType} #{r.targetId}</td>
              <td>{r.tenantName || r.tenantId.slice(0, 8)}</td>
              <td className="small">{r.reporterName || '—'}{r.reporterPhone ? ' (' + r.reporterPhone + ')' : ''}</td>
              <td className="small truncate" title={r.reason}>{r.reason}</td>
              <td>
                <span className={'badge ' + (r.status === 'open' ? 'warn' : r.status === 'resolved' ? 'ok' : 'muted')}>
                  {r.status}
                </span>
                {r.outcome && (
                  <div className="small" style={{ color: 'var(--muted)', marginTop: 4 }}>
                    {r.outcome}
                  </div>
                )}
                {r.resolution && (
                  <div className="small" style={{ color: 'var(--muted)', marginTop: 4 }}>
                    “{r.resolution}”
                  </div>
                )}
              </td>
              <td className="small">{new Date(r.createdAt).toLocaleDateString()}</td>
              <td>
                {r.status === 'open' && (
                  <>
                    <button className="btn small" onClick={(e) => { e.stopPropagation(); void actOnReport(r, 'resolve'); }}>Resolve</button>{' '}
                    <button className="btn small warn" onClick={(e) => { e.stopPropagation(); void actOnReport(r, 'dismiss'); }}>Dismiss</button>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      )}
      <div className="row2" style={{ marginBottom: 28 }}>
        <button className="btn small ghost" disabled={reportsMeta.page <= 1} onClick={() => setReportPage(reportsMeta.page - 1)}>
          ← Prev
        </button>
        <span className="small">
          Page {reportsMeta.page} of {reportTotalPages} · {reportsMeta.total} report{reportsMeta.total === 1 ? '' : 's'}
        </span>
        <button className="btn small ghost" disabled={reportsMeta.page >= reportTotalPages} onClick={() => setReportPage(reportsMeta.page + 1)}>
          Next →
        </button>
      </div>
      </>
      )}
      {tab === 'settings' && (
      <>
      {/* adm-19: typed controls rendered from the platform-settings schema. */}
      <div className="card" style={{ marginBottom: 16 }}>
        <h3>Platform settings</h3>
        <p className="small" style={{ margin: '0 0 10px' }}>
          Secrets (API keys, tokens) are rejected here — use environment variables or a secret manager.
        </p>
        {settingsLoading && <p className="muted" role="status">Loading…</p>}
        {!settingsLoading && settings && settings.filter((s) => s.source !== 'legacy').length === 0 && (
          <p className="muted">No platform settings configured yet.</p>
        )}
        {!settingsLoading && settings && settings.filter((s) => s.source !== 'legacy').length > 0 && (
        <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Setting</th>
              <th>Value</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {settings.filter((s) => s.source !== 'legacy').map((s) => {
              const busy = settingBusyKey === s.key;
              const draft = settingDrafts[s.key] ?? '';
              return (
                <tr key={s.key}>
                  <td>
                    <code>{s.key}</code>
                    {s.doc && <div className="small muted">{s.doc}</div>}
                  </td>
                  <td className="small">
                    {s.reserved ? (
                      <span className="muted">Reserved — not yet wired</span>
                    ) : s.type === 'boolean' ? (
                      <button
                        className="btn small"
                        aria-label={'Toggle ' + s.key}
                        aria-pressed={s.value === 'true'}
                        disabled={busy}
                        onClick={() => void saveTypedSetting(s.key, s.value === 'true' ? 'false' : 'true')}
                      >
                        {busy ? 'Saving…' : s.value === 'true' ? 'On' : 'Off'}
                      </button>
                    ) : s.type === 'integer' ? (
                      <input
                        aria-label={'Value for ' + s.key}
                        type="number"
                        value={draft}
                        placeholder={s.value ?? ''}
                        onChange={(e) => setSettingDrafts((d) => ({ ...d, [s.key]: e.target.value }))}
                      />
                    ) : (
                      <input
                        aria-label={'Value for ' + s.key}
                        type="password"
                        value={draft}
                        placeholder="Paste a new value"
                        onChange={(e) => setSettingDrafts((d) => ({ ...d, [s.key]: e.target.value }))}
                      />
                    )}
                  </td>
                  <td><span className={'badge ' + (s.set ? 'ok' : 'warn')}>{s.set ? 'set' : 'default'}</span></td>
                  <td>
                    {!s.reserved && s.type !== 'boolean' && (
                      <>
                        <button
                          className="btn small"
                          aria-label={'Save ' + s.key}
                          disabled={busy}
                          onClick={() => void saveTypedSetting(s.key, draft)}
                        >
                          {busy ? 'Saving…' : 'Save'}
                        </button>{' '}
                      </>
                    )}
                    {!s.reserved && (
                      <button className="btn small ghost" disabled={busy} onClick={() => void clearSetting(s)}>Reset</button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
        )}
      </div>
      {settings && settings.some((s) => s.source === 'legacy') && (
      <div className="card" style={{ marginBottom: 16 }}>
        <h3>Legacy settings (read-only)</h3>
        <p className="small muted">Keys stored before the typed schema existed; rejected on write — migrate them to a wired key or remove them.</p>
        <div className="tablewrap">
        <table>
          <thead><tr><th>Key</th><th>Value (masked)</th><th>Status</th></tr></thead>
          <tbody>
            {settings.filter((s) => s.source === 'legacy').map((s) => (
              <tr key={s.key}>
                <td><code>{s.key}</code></td>
                <td className="small">{s.preview}</td>
                <td><span className="badge warn">legacy</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>
      )}
      {/* adm-19: the raw KV editor stays available for operators behind a disclosure. */}
      <details className="card">
        <summary><b>Advanced (raw KV)</b></summary>
        <div className="search-row" style={{ marginTop: 8 }}>
          <input aria-label="Setting key" placeholder="Setting key" value={settingKey} onChange={(e) => setSettingKey(e.target.value)} />
          <input aria-label="Setting value" placeholder="Value" value={settingValue} onChange={(e) => setSettingValue(e.target.value)} />
          <button
            className="btn small"
            disabled={settingSaving || !settingKey.trim() || !settingValue}
            onClick={() => void saveSetting()}
          >
            {settingSaving ? 'Saving…' : 'Save'}
          </button>
        </div>
        <p className="small" style={{ margin: '10px 0 0' }}>
          Only wired keys are accepted; secret-shaped keys return SETTING_IS_SECRET.
        </p>
      </details>
      </>
      )}
      {tab === 'ops' && (
      <>
      {opsLoading && <p className="muted" role="status">Loading…</p>}
      <div className="kpis">
        <div className="kpi-card"><span className="label">Total shops</span><span className="num">{kpis ? compact(kpis.total_shops) : '—'}</span></div>
        <div className="kpi-card"><span className="label">Approved</span><span className="num">{kpis ? compact(kpis.approved_shops) : '—'}</span></div>
        <div className="kpi-card"><span className="label">Pending approval</span><span className={'num' + (kpis && kpis.pending_shops > 0 ? ' warn' : '')}>{kpis ? compact(kpis.pending_shops) : '—'}{kpis && kpis.pending_shops > 0 && <span className="sr-only"> (warning)</span>}</span></div>
        <div className="kpi-card"><span className="label">Suspended</span><span className="num">{kpis ? compact(kpis.suspended_shops) : '—'}</span></div>
        <div className="kpi-card"><span className="label">Deleted</span><span className="num">{kpis ? compact(kpis.deleted_shops) : '—'}</span></div>
        <div className="kpi-card"><span className="label">Active subscriptions</span><span className="num">{kpis ? compact(kpis.active_subscriptions) : '—'}</span></div>
        <div className="kpi-card"><span className="label">Platform MRR</span><span className="num">{kpis ? 'Rs ' + compact(Math.round(kpis.mrr_paisa / 100)) : '—'}</span></div>
      </div>
      <h2>Outbox health</h2>
      {outbox && outbox.stuck > 0 && (
        <div className="notice warn" style={{ marginBottom: 14 }}>
          <span>⚠</span>
          <span className="small">
            {outbox.stuck} event(s) stuck in <b>processing</b> for over 5 minutes — the worker may be down.
          </span>
        </div>
      )}
      <div className="kpis">
        <div className="kpi-card"><span className="label">Pending</span><span className="num">{outbox?.stats.find((s) => s.status === 'pending')?.n ?? 0}</span></div>
        <div className="kpi-card"><span className="label">Failed</span><span className={'num' + ((outbox?.stats.find((s) => s.status === 'failed')?.n ?? 0) > 0 ? ' warn' : '')}>{outbox?.stats.find((s) => s.status === 'failed')?.n ?? 0}{(outbox?.stats.find((s) => s.status === 'failed')?.n ?? 0) > 0 && <span className="sr-only"> (warning)</span>}</span></div>
        <div className="kpi-card"><span className="label">Stuck in processing</span><span className={'num' + ((outbox?.stuck ?? 0) > 0 ? ' warn' : '')}>{outbox?.stuck ?? 0}{(outbox?.stuck ?? 0) > 0 && <span className="sr-only"> (warning)</span>}</span></div>
      </div>
      {!outbox && !outboxError && <p className="muted" role="status">Loading…</p>}
      {!outbox && outboxError && (
        <p className="error" role="alert">
          {outboxError}{' '}
          <button className="btn small ghost" onClick={() => { setOutboxError(''); void refresh(); }}>Retry</button>
        </p>
      )}
      {outbox && (
      <div className="tablewrap">
      <table>
        <thead>
          <tr><th>Kind</th><th>Tenant</th><th>Status</th><th>Attempts</th><th>Last error</th><th>Next attempt</th></tr>
        </thead>
        <tbody>
          {outbox.recent.slice(0, 8).map((e) => (
            <tr key={e.id}>
              <td>{e.kind}</td>
              <td className="small">{e.tenantId ? e.tenantId.slice(0, 8) + '…' : '—'}</td>
              <td>
                <span className={'badge ' + (e.status === 'done' ? 'ok' : e.status === 'failed' ? 'warn' : e.status === 'processing' ? 'info' : '')}>
                  {e.status}
                </span>
              </td>
              <td>{e.attempts}</td>
              <td className="small">{e.lastError ?? '—'}</td>
              <td className="small">{new Date(e.nextAttemptAt).toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      )}
      <h2>API health</h2>
      {health ? (
        health.ok ? (
          <div className="row2" style={{ flexWrap: 'wrap', gap: 12, marginBottom: 28 }}>
            <span className={'badge ' + (health.data?.status === 'ok' ? 'ok' : 'warn')}>
              status: {health.data?.status ?? 'ok'}
            </span>
            <span className={'badge ' + (health.data?.db === 'ok' ? 'ok' : 'warn')}>
              db: {health.data?.db ?? 'unknown'}
            </span>
            {health.data?.uptime !== undefined && (
              <span className="small" style={{ color: 'var(--muted)' }}>
                uptime {Math.floor(health.data.uptime)}s · env {health.data.env ?? '—'}
              </span>
            )}
          </div>
        ) : (
          <p className="error" role="alert">
            API health is unreachable.{' '}
            <button className="btn small ghost" onClick={() => void loadOps()}>Retry</button>
          </p>
        )
      ) : (
        <p className="muted" role="status">Loading…</p>
      )}
      </>
      )}
      {tab === 'shops' && (
      <>
      {workspace && (
      <>
      <div className="notice info" style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <span className="small">
          <b>Support session</b> for {workspace.shop.name} — reason: “{workspace.reason}” · read-only support access · every dashboard tab is a new audited session · sessions expire in 15 minutes
        </span>
        <button className="btn small" onClick={() => void openDashboardTab(workspace.shop, 'today')}>
          Open Shop Dashboard (Read-only)
        </button>
      </div>
      {detailLoading && <p className="muted" role="status">Loading…</p>}
      {!detailLoading && shopDetail && (
      <>
      <div className="kpis">
        <div className="kpi-card"><span className="label">Products</span><span className="num">{shopDetail.counts.products}</span></div>
        <div className="kpi-card"><span className="label">Orders</span><span className="num">{shopDetail.counts.orders}</span></div>
        <div className="kpi-card"><span className="label">Invoices</span><span className="num">{shopDetail.counts.invoices}</span></div>
        <div className="kpi-card"><span className="label">Customers</span><span className="num">{shopDetail.counts.customers}</span></div>
      </div>
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="row2" style={{ marginBottom: 12 }}>
          <button className="btn small ghost" onClick={closeWorkspace}>← Back to shops</button>
          <span className={'badge ' + ((shopDetail?.status ?? workspace.shop.status) === 'approved' ? 'ok' : (shopDetail?.status ?? workspace.shop.status) === 'suspended' ? 'warn' : 'info')}>{(shopDetail?.status ?? workspace.shop.status)}</span>
          <span className="small muted">/{shopDetail.slug} · created {new Date(shopDetail.createdAt).toLocaleDateString()}</span>
        </div>
        <h3>Owner</h3>
        {shopDetail.owner ? (
          <p className="small">{shopDetail.owner.name} · {shopDetail.owner.phone}{shopDetail.owner.email ? ' · ' + shopDetail.owner.email : ''}</p>
        ) : (
          <p className="small muted">No active owner role assignment for this shop.</p>
        )}
        <h3>Settings</h3>
        <p className="small">
          City: {shopDetail.settings.city || '—'} · Phone: {shopDetail.settings.phone || '—'} · Address: {shopDetail.settings.address || '—'} · Invoice prefix: {shopDetail.settings.invoice_prefix}
        </p>
        <h3>Subscription</h3>
        <p className="small">
          {shopDetail.planName}{shopDetail.subscriptionCycle ? ' · ' + shopDetail.subscriptionCycle : ''}{shopDetail.subscriptionStatus ? ' · ' + shopDetail.subscriptionStatus : ''}
        </p>
        <div className="search-row" style={{ marginTop: 8 }}>
          <button className="btn small" disabled={shopBusy !== null || (shopDetail?.status ?? workspace.shop.status) === 'approved'} onClick={() => void act(workspace.shop.id, 'approve', workspace.shop.name)}>{shopBusy === workspace.shop.id ? 'Working…' : 'Approve'}</button>{' '}
          <button className="btn small warn" disabled={shopBusy !== null || (shopDetail?.status ?? workspace.shop.status) === 'suspended'} onClick={() => void act(workspace.shop.id, 'suspend', workspace.shop.name)}>{shopBusy === workspace.shop.id ? 'Working…' : 'Suspend'}</button>{' '}
          <button className="btn small" disabled={shopBusy !== null || (shopDetail?.status ?? workspace.shop.status) !== 'suspended'} onClick={() => void act(workspace.shop.id, 'reactivate', workspace.shop.name)}>{shopBusy === workspace.shop.id ? 'Working…' : 'Reactivate'}</button>{' '}
          <button className="btn small" disabled={shopBusy !== null} onClick={() => setSubscribeModal({ shop: workspace.shop })}>Subscribe / change plan</button>
        </div>
      </div>
      <h2>Open in shop dashboard (read-only)</h2>
      <div className="row2" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 28 }}>
        {(([
          ['Products', 'catalog'],
          ['Orders & invoices', 'orders'],
          ['Customers', 'customers'],
          ['Today / KPIs', 'today'],
          ['Settings', 'security']
        ]) as const).map(([label, dashTab]) => (
          <button
            key={label}
            className="btn small"
            onClick={() => void openDashboardTab(workspace.shop, dashTab)}
          >
            {label} →
          </button>
        ))}
      </div>
      </>
      )}
      {!detailLoading && !shopDetail && <p className="error">Could not load shop detail — check the API and refresh.</p>}
      </>
      )}
      {!workspace && (
      <>
      <div className="kpis">
        <div className="kpi-card"><span className="label">Total shops</span><span className="num">{kpis ? kpis.total_shops : '—'}</span></div>
        <div className="kpi-card"><span className="label">Pending approval</span><span className={'num' + (kpis && kpis.pending_shops > 0 ? ' warn' : '')}>{kpis ? kpis.pending_shops : '—'}{kpis && kpis.pending_shops > 0 && <span className="sr-only"> (warning)</span>}</span></div>
        <div className="kpi-card"><span className="label">Suspended</span><span className="num">{kpis ? kpis.suspended_shops : '—'}</span></div>
        <div className="kpi-card"><span className="label">Subscription MRR</span><span className="num">{mrrPaisa !== null ? 'Rs ' + Math.round(mrrPaisa / 100) : '—'}</span></div>
      </div>
      {/* adm-09: server-side search + status tabs + plan filter (newest first). */}
      <div className="search-row" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
        <input
          aria-label="Search shops"
          placeholder="Search name, slug or city"
          value={shopSearch}
          onChange={(e) => setShopSearch(e.target.value)}
        />
        <select aria-label="Filter by plan" value={shopPlan} onChange={(e) => setShopPlan(e.target.value)}>
          <option value="">All plans</option>
          {plans.map((p) => (
            <option key={p.id} value={p.name}>{p.name}</option>
          ))}
        </select>
      </div>
      <div className="search-row" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
        {([['', 'All'], ['pending', 'Pending'], ['approved', 'Approved'], ['suspended', 'Suspended'], ['deleted', 'Deleted']] as const).map(([value, label]) => (
          <button
            key={label}
            className={'btn small' + (shopStatus === value ? '' : ' ghost')}
            aria-pressed={shopStatus === value}
            onClick={() => setShopStatus(value)}
          >
            {label}
            {value === 'pending' && kpis ? ' (' + kpis.pending_shops + ')' : ''}
            {value === 'suspended' && kpis ? ' (' + kpis.suspended_shops + ')' : ''}
          </button>
        ))}
      </div>
      {listLoading && <p className="muted" role="status">Loading shops…</p>}
      {!listLoading && shops.length === 0 && <p className="muted">No shops yet.</p>}
      {!listLoading && shops.length > 0 && (
      <div className="tablewrap">
      <table>
        <thead>
          <tr>
            <th>Shop</th>
            <th>Slug</th>
            <th>City</th>
            <th>Plan</th>
            <th>Status</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          {shops.map((s) => (
            <tr key={s.id}>
              <td>{s.name}</td>
              <td>/{s.slug}</td>
              <td>{s.city}</td>
              <td>{s.planName}</td>
              <td>
                <span className={'badge ' + (s.status === 'approved' ? 'ok' : s.status === 'suspended' ? 'warn' : 'info')}>
                  {s.status}
                </span>
                {s.status === 'suspended' && s.suspendedReason && (
                  <div className="small" style={{ color: 'var(--muted)', marginTop: 4 }}>
                    “{s.suspendedReason}”
                  </div>
                )}
              </td>
              <td>
                <button className="btn small" disabled={shopBusy !== null || s.status === 'approved'} onClick={() => void act(s.id, 'approve', s.name)}>
                  {shopBusy === s.id ? 'Working…' : 'Approve'}
                </button>{' '}
                <button className="btn small warn" disabled={shopBusy !== null || s.status === 'suspended'} onClick={() => void act(s.id, 'suspend', s.name)}>
                  {shopBusy === s.id ? 'Working…' : 'Suspend'}
                </button>{' '}
                <button className="btn small" disabled={shopBusy !== null || s.status !== 'suspended'} onClick={() => void act(s.id, 'reactivate', s.name)}>
                  {shopBusy === s.id ? 'Working…' : 'Reactivate'}
                </button>{' '}
                <button className="btn small" disabled={shopBusy !== null} onClick={() => void openWorkspace(s)}>
                  Open workspace
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      )}
      {shopMeta.has_more && (
        <p className="small muted" style={{ marginTop: 8 }}>
          Showing first {shops.length} of {shopMeta.total} — narrow the filters or load more.
        </p>
      )}
      {shopMeta.has_more && shopMeta.next_cursor && (
        <button className="btn small" disabled={shopsLoadingMore} onClick={() => void loadMoreShops()}>
          {shopsLoadingMore ? 'Loading…' : 'Load more'}
        </button>
      )}
      </>
      )}
      <h2>Audit log (newest first)</h2>
      {/* adm-15: server-side filters, applied explicitly so typing does not
          fire a request per keystroke. */}
      <div className="search-row" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
        <input
          aria-label="Audit action filter"
          placeholder="Action (e.g. shop.approve)"
          value={auditActionInput}
          onChange={(e) => setAuditActionInput(e.target.value)}
        />
        <input
          aria-label="Audit actor filter"
          placeholder="Actor UUID"
          value={auditActorInput}
          onChange={(e) => setAuditActorInput(e.target.value)}
        />
        <input
          aria-label="Audit tenant filter"
          placeholder="Tenant UUID"
          value={auditTenantInput}
          onChange={(e) => setAuditTenantInput(e.target.value)}
        />
        <input
          aria-label="Audit from date"
          type="date"
          value={auditFromInput}
          onChange={(e) => setAuditFromInput(e.target.value)}
        />
        <input
          aria-label="Audit to date"
          type="date"
          value={auditToInput}
          onChange={(e) => setAuditToInput(e.target.value)}
        />
        <button className="btn small" onClick={applyAuditFilters}>Apply filters</button>
        <button className="btn small ghost" onClick={clearAuditFilters}>Clear filters</button>
      </div>
      <div className="row2" style={{ marginBottom: 10 }}>
        <button className="btn small ghost" disabled={csvBusy} onClick={() => void exportAuditCsv()}>
          {csvBusy ? 'Exporting…' : 'Export CSV'}
        </button>
      </div>
      {!listLoading && audit.length === 0 && <p className="muted">No audit entries.</p>}
      {audit.length > 0 && (
      <div className="tablewrap">
      <table>
        <thead>
          <tr>
            <th>At</th>
            <th>Actor</th>
            <th>Action</th>
            <th>Resource</th>
            <th>Reason</th>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          {audit.map((a, i) => (
            <tr key={a.at + '|' + a.action + '|' + i}>
              <td>{new Date(a.at).toLocaleString()}</td>
              <td>
                {a.actorLabel ?? a.actor}
                {a.tenantName && <div className="small muted">{a.tenantName}</div>}
              </td>
              <td>{a.action}</td>
              <td>{a.resource}</td>
              <td>{a.reason ?? ''}</td>
              <td>
                <details>
                  <summary className="small">Diff</summary>
                  <pre className="small" style={{ whiteSpace: 'pre-wrap', maxWidth: 360 }}>
                    {JSON.stringify({ before: a.before ?? null, after: a.after ?? null }, null, 2)}
                  </pre>
                </details>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      )}
      {auditMeta.has_more && (
        <p className="small muted" style={{ marginTop: 8 }}>
          Showing first {audit.length} of {auditMeta.total} — narrow the filters or export CSV for the full range.
        </p>
      )}
      {auditMeta.has_more && auditMeta.next_cursor && (
        <button className="btn small" disabled={auditLoadingMore} onClick={() => void loadMoreAudit()}>
          {auditLoadingMore ? 'Loading…' : 'Load more'}
        </button>
      )}
      </>
      )}
      </main>
      </div>
      {confirmReq && (
        <ConfirmModal
          message={confirmReq.message}
          onConfirm={() => {
            const r = confirmReq.resolve;
            setConfirmReq(null);
            r(true);
          }}
          onCancel={() => {
            const r = confirmReq.resolve;
            setConfirmReq(null);
            r(false);
          }}
        />
      )}
      {promptReq && (
        <PromptModal
          message={promptReq.message}
          defaultValue={promptReq.defaultValue}
          onSubmit={(v) => {
            const r = promptReq.resolve;
            setPromptReq(null);
            r(v);
          }}
          onCancel={() => {
            const r = promptReq.resolve;
            setPromptReq(null);
            r(null);
          }}
        />
      )}
      {planEditor && (
        <PlanFormModal
          plan={planEditor.plan}
          onSave={(body) => savePlan(planEditor.plan, body)}
          onCancel={() => setPlanEditor(null)}
        />
      )}
      {subscribeModal && (
        <SubscribeFormModal
          shop={subscribeModal.shop}
          plans={plans}
          onSave={(body) => saveSubscribe(subscribeModal.shop, body)}
          onCancel={() => setSubscribeModal(null)}
        />
      )}
    </>
  );
}
