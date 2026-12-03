import { useEffect, useRef, useState } from 'react';
import { formatPaisa, formatPktDateTime } from '@clothmarket/shared';
import { api } from '../lib/api';
import { Bdi } from '../lib/bidi';
import { subscriptionStatusLabel } from '../lib/shop-status';
import PlanFormModal from '../modals/PlanFormModal';
import SubscribeFormModal from '../modals/SubscribeFormModal';
import type { AdminShopDetail, DunningResult, Plan, PlatformKpis, Shop } from '../types';

// Billing tab (ARCH-008): plan catalogue, dunning pass, shop subscriptions.
// Plans/shops/kpis stay in the shell (shared with other tabs); the tab owns
// the plan editor + subscribe modals and the billing-only actions.
export default function BillingTab(props: {
  shops: Shop[];
  plans: Plan[];
  kpis: PlatformKpis | null;
  listLoading: boolean;
  shopBusy: string | null;
  refresh: () => Promise<void>;
  setError: (message: string) => void;
  askConfirm: (message: string) => Promise<boolean>;
  askPrompt: (message: string, defaultValue?: string) => Promise<string | null>;
  // adm-12: the subscribe flow lives in the shell so the open workspace stays
  // in sync after a subscription change.
  saveSubscribe: (
    shop: Shop,
    body: { plan_id: string; cycle: 'monthly' | 'yearly'; reason?: string }
  ) => Promise<string | null>;
}) {
  // adm-10: plan CRUD editor modal (null plan = create).
  const [planEditor, setPlanEditor] = useState<{ plan: Plan | null } | null>(null);
  // adm-12: subscribe-form modal state.
  const [subscribeModal, setSubscribeModal] = useState<{ shop: Shop } | null>(null);
  // adm-08: console wiring for the overdue-subscription lifecycle.
  const [dunningBusy, setDunningBusy] = useState(false);
  const [dunningResult, setDunningResult] = useState<DunningResult | null>(null);
  // SYS2-ADM-002: the shops LIST does not carry the payment reference, so
  // enrich pending_payment rows from the shop-detail endpoint. The fetched
  // detail is what the Verify-payment confirm dialog names.
  const [paymentDetails, setPaymentDetails] = useState<Record<string, AdminShopDetail>>({});
  const fetchedPaymentRefs = useRef<Set<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    for (const shop of props.shops) {
      if (shop.subscriptionStatus !== 'pending_payment' || fetchedPaymentRefs.current.has(shop.id)) continue;
      void (api('/admin/shops/' + shop.id) as Promise<AdminShopDetail>)
        .then((detail) => {
          // SYS5-ADM-006: only mark fetched once the request resolved — a
          // transient failure leaves the id unmarked so the next list change
          // retries instead of skipping the row forever.
          fetchedPaymentRefs.current.add(shop.id);
          if (!cancelled) setPaymentDetails((prev) => ({ ...prev, [shop.id]: detail }));
        })
        .catch(() => {
          // Best effort — the Verify confirm re-fetches and surfaces errors.
          fetchedPaymentRefs.current.delete(shop.id);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [props.shops]);

  // adm-09: platform KPI cards read /admin/kpis (SQL aggregate) instead of
  // client-side math over the (now paginated) shops page.
  const mrrPaisa = props.kpis?.mrr_paisa ?? null;

  // dash-08: verify a shop's captured payment and activate the pending plan.
  // SYS2-ADM-002: load the shop detail first and name the payment reference
  // (and request time) in the confirm dialog — activating a paid plan must not
  // be a blind action where a mistyped/fraudulent ref passes unnoticed.
  const verifySubscription = async (shop: Shop) => {
    let detail = paymentDetails[shop.id];
    if (!detail) {
      try {
        detail = (await api('/admin/shops/' + shop.id)) as AdminShopDetail;
        setPaymentDetails((prev) => ({ ...prev, [shop.id]: detail as AdminShopDetail }));
      } catch (e) {
        props.setError(e instanceof Error ? e.message : String(e));
        return;
      }
    }
    const ref = detail.subscriptionPaymentRef ?? '—';
    const requested = detail.subscriptionRequestedAt
      ? formatPktDateTime(detail.subscriptionRequestedAt)
      : '—';
    const ok = await props.askConfirm(
      'Verify payment for "' +
        shop.name +
        '" and activate ' +
        detail.planName +
        '? Payment ref: ' +
        ref +
        ' · requested ' +
        requested +
        '.'
    );
    if (!ok) return;
    try {
      await api('/admin/shops/' + shop.id + '/subscription/verify', 'POST');
      await props.refresh();
    } catch (e) {
      props.setError(e instanceof Error ? e.message : String(e));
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
      await props.refresh();
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };

  const togglePlanActive = async (p: Plan) => {
    const ok = await props.askConfirm(
      p.active
        ? `Deactivate "${p.name}"? It disappears from the public catalogue and cannot be chosen for new subscriptions.`
        : `Reactivate "${p.name}"? It becomes available for new subscriptions.`
    );
    if (!ok) return;
    try {
      await api('/admin/plans/' + encodeURIComponent(p.id), 'PATCH', { active: !p.active });
      await props.refresh();
    } catch (e) {
      props.setError(e instanceof Error ? e.message : String(e));
    }
  };

  // adm-08: on-demand dunning pass from the console.
  const runDunning = async () => {
    if (
      !(await props.askConfirm(
        'Run the overdue-subscription pass now? Overdue trial/active subscriptions move to dunning; 3+ day overdue dunning subscriptions are suspended.'
      ))
    ) {
      return;
    }
    setDunningBusy(true);
    try {
      const res = (await api('/admin/billing/run-dunning', 'POST')) as { dunning: number; suspended: number };
      setDunningResult({ ...res, at: new Date().toISOString() });
      props.setError('');
      await props.refresh(); // subscription statuses may have changed
    } catch (e) {
      props.setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDunningBusy(false);
    }
  };

  const cancelSubscription = async (s: Shop) => {
    if (!(await props.askConfirm('Cancel the ' + s.planName + ' subscription for ' + s.name + '? This ends the subscription immediately.'))) {
      return;
    }
    const reason = await props.askPrompt('Cancellation reason (recorded in the audit log):');
    if (reason === null) return; // prompt cancelled — abort
    try {
      await api('/admin/shops/' + s.id + '/subscription/cancel', 'POST', { reason: reason.trim() || undefined });
      props.setError('');
      await props.refresh();
    } catch (e) {
      props.setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
    <div className="kpis">
      <div className="kpi-card"><span className="label">Plans active</span><span className="num">{props.plans.filter((p) => p.active).length}</span></div>
      <div className="kpi-card"><span className="label">Plans inactive</span><span className={'num' + (props.plans.some((p) => !p.active) ? ' warn' : '')}>{props.plans.filter((p) => !p.active).length}{props.plans.some((p) => !p.active) && <span className="sr-only"> (warning)</span>}</span></div>
      <div className="kpi-card"><span className="label">Subscribed shops</span><span className="num">{props.kpis ? props.kpis.active_subscriptions : '—'}</span></div>
      <div className="kpi-card"><span className="label">Subscription MRR</span><span className="num">{mrrPaisa !== null ? formatPaisa(mrrPaisa) : '—'}</span></div>
    </div>
    <div className="row2" style={{ marginBottom: 10 }}>
      <h2 style={{ margin: 0 }}>Plans</h2>
      <button className="btn small" onClick={() => setPlanEditor({ plan: null })}>New plan</button>
    </div>
    {props.listLoading && <p className="muted" role="status">Loading plans…</p>}
    {!props.listLoading && props.plans.length === 0 && <p className="muted">No plans yet.</p>}
    {!props.listLoading && props.plans.length > 0 && (
    <div className="tablewrap">
    <table>
      <thead>
        <tr><th>Plan</th><th>Monthly</th><th>Yearly</th><th>Commission</th><th>Limits</th><th>Status</th><th>Action</th></tr>
      </thead>
      <tbody>
        {props.plans.map((p) => (
          <tr key={p.id}>
            <td>{p.name}</td>
            <td>{formatPaisa(p.monthlyPricePaisa)}</td>
            <td>{formatPaisa(p.yearlyPricePaisa)}</td>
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
          Last run {formatPktDateTime(dunningResult.at)}: {dunningResult.dunning} → dunning,{' '}
          {dunningResult.suspended} → suspended
        </span>
      )}
    </div>
    <h2>Shop subscriptions</h2>
    {!props.listLoading && props.shops.length === 0 && <p className="muted">No shops yet.</p>}
    {!props.listLoading && props.shops.length > 0 && (
    <div className="tablewrap">
    <table>
      <thead>
        <tr><th>Shop</th><th>Current plan</th><th>Cycle</th><th>Status</th><th>Renewal</th><th>Action</th></tr>
      </thead>
      <tbody>
        {props.shops.map((s) => (
          <tr key={s.id}>
            <td><Bdi>{s.name}</Bdi></td>
            <td><Bdi>{s.planName}</Bdi></td>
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
                  {subscriptionStatusLabel(s.subscriptionStatus)}
                </span>
              ) : (
                '—'
              )}
            </td>
            <td>{s.subscriptionPeriodEnd ? formatPktDateTime(s.subscriptionPeriodEnd) : '—'}</td>
            <td>
              <button className="btn small" disabled={props.shopBusy !== null} onClick={() => setSubscribeModal({ shop: s })}>Subscribe / change plan</button>{' '}
              {s.subscriptionStatus === 'pending_payment' && (
                <>
                  <button className="btn small" style={{ marginLeft: 6 }} disabled={props.shopBusy !== null} onClick={() => void verifySubscription(s)}>Verify payment</button>
                  <div className="small muted" style={{ marginTop: 4 }}>
                    Payment ref: <Bdi>{paymentDetails[s.id]?.subscriptionPaymentRef ?? '—'}</Bdi> · Requested:{' '}
                    {paymentDetails[s.id]?.subscriptionRequestedAt
                      ? formatPktDateTime(paymentDetails[s.id].subscriptionRequestedAt as string)
                      : '—'}
                  </div>
                </>
              )}{' '}
              <button
                className="btn small warn"
                disabled={props.shopBusy !== null || !s.subscriptionStatus || !['active', 'trial', 'dunning'].includes(s.subscriptionStatus)}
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
        plans={props.plans}
        onSave={async (body) => {
          const err = await props.saveSubscribe(subscribeModal.shop, body);
          if (!err) setSubscribeModal(null);
          return err;
        }}
        onCancel={() => setSubscribeModal(null)}
      />
    )}
    </>
  );
}
