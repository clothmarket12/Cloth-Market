import { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatPaisa } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';

/**
 * Plan pill + upgrade dialog (E1 billing, FR-SUB-003/004).
 *
 * Builds against the live API contract (verified on http://localhost:3000/api/v1):
 *   GET  /plans                    → BillingPlan[]
 *   GET  /subscriptions/me         → BillingSubscription | 404 { code: 'NO_SUBSCRIPTION' }
 *   POST /subscriptions/subscribe  → BillingSubscription (body { plan_id, cycle, payment_ref? })
 * Every error is problem+json ({ code, message }), surfaced by the shared api() helper.
 */

type Cycle = 'monthly' | 'yearly';

interface BillingPlan {
  id: string;
  name: string;
  monthlyPricePaisa: number;
  yearlyPricePaisa: number;
  limits?: { products?: number; staff?: number };
  commissionBps?: number;
  commissionCapPaisa?: number | null;
  active?: boolean;
}

interface BillingSubscription {
  id: string;
  tenantId: string;
  planId: string;
  planName: string;
  cycle: Cycle;
  status: 'trial' | 'active' | 'dunning' | 'suspended' | 'cancelled';
  currentPeriodEnd: string;
  paymentRef?: string | null;
  cancelReason?: string | null;
  cancelledAt?: string | null;
  createdAt: string;
}

const DAY_MS = 86_400_000;
const NOTICE_MS = 6_000;

async function fetchSubscription(): Promise<BillingSubscription> {
  return api<BillingSubscription>('/subscriptions/me');
}

async function fetchPlans(): Promise<BillingPlan[]> {
  const plans = await api<BillingPlan[]>('/plans');
  return plans.filter((p) => p.active !== false);
}

async function postSubscribe(planId: string, cycle: Cycle): Promise<BillingSubscription> {
  return api<BillingSubscription>('/subscriptions/subscribe', 'POST', { plan_id: planId, cycle });
}

/** Ceil remaining trial time to whole days, clamped at 0. */
function trialDaysLeft(currentPeriodEnd: string, nowMs: number): number {
  const endMs = new Date(currentPeriodEnd).getTime();
  if (!Number.isFinite(endMs)) return 0;
  return Math.max(0, Math.ceil((endMs - nowMs) / DAY_MS));
}

export default function PlanPill() {
  const { t } = useI18n();
  const [subscription, setSubscription] = useState<BillingSubscription | null>(null);
  const [subError, setSubError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [open, setOpen] = useState(false);
  const [cycle, setCycle] = useState<Cycle>('monthly');
  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [plansLoading, setPlansLoading] = useState(false);
  const [plansError, setPlansError] = useState('');
  const [subscribeBusy, setSubscribeBusy] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState('');
  const [notice, setNotice] = useState('');

  const pillRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const refreshSubscription = useCallback(() => {
    fetchSubscription()
      .then((sub) => {
        setSubscription(sub);
        setSubError('');
      })
      .catch((e) => {
        const err = e as { code?: string; status?: number };
        if (err.status === 404 || err.code === 'NO_SUBSCRIPTION') {
          setSubscription(null);
          setSubError('');
        } else {
          setSubError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => setLoaded(true));
  }, []);

  // Load /subscriptions/me on mount (deferred setState only — no sync state in the effect).
  useEffect(() => {
    refreshSubscription();
  }, [refreshSubscription]);

  // Keep the trial countdown fresh: recompute the clock once a minute.
  useEffect(() => {
    if (subscription?.status !== 'trial') return;
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [subscription?.status]);

  // Auto-dismiss the success notice.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const loadPlans = useCallback(async () => {
    setPlansLoading(true);
    setPlansError('');
    try {
      setPlans(await fetchPlans());
    } catch (e) {
      setPlansError(e instanceof Error ? e.message : String(e));
    } finally {
      setPlansLoading(false);
    }
  }, []);

  // Escape closes the dialog and returns focus to the pill; Tab is trapped
  // inside the dialog while open (cycle-3 a11y).
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        pillRef.current?.focus();
        return;
      }
      if (event.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || !dialogRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    dialogRef.current?.focus();
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const closeDialog = () => {
    setOpen(false);
    pillRef.current?.focus();
  };

  const openUpgrade = () => {
    setOpen(true);
    refreshSubscription();
    void loadPlans();
  };

  const subscribe = async (plan: BillingPlan) => {
    setSubscribeBusy(plan.id);
    setDialogError('');
    try {
      await postSubscribe(plan.id, cycle);
      setOpen(false);
      refreshSubscription();
      setNotice(t('billing.subscribeSuccess', { plan: plan.name }));
    } catch (e) {
      setDialogError(t('billing.subscribeError', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setSubscribeBusy(null);
    }
  };

  const isCurrentPlan = (plan: BillingPlan) => subscription !== null && subscription.planId === plan.id && subscription.cycle === cycle;

  const statusLabel = subscription ? t('billing.status.' + subscription.status) : '';

  return (
    <>
      {notice !== '' && (
        <div className="notice ok" role="status">
          <span className="small">{notice}</span>
        </div>
      )}

      <button
        type="button"
        className="plan-pill"
        aria-label={t('billing.pillLabel')}
        aria-haspopup="dialog"
        aria-expanded={open}
        ref={pillRef}
        onClick={openUpgrade}
      >
        {subscription ? (
          <>
            <span className="plan-pill-top">
              <span className="plan-pill-name"><Ltr>{subscription.planName}</Ltr></span>
              <span className={'plan-status ' + subscription.status}>{statusLabel}</span>
            </span>
            {subscription.status === 'trial' && (
              <span className="plan-pill-sub">
                <bdi>{t('billing.trialDaysLeft', { days: trialDaysLeft(subscription.currentPeriodEnd, nowMs) })}</bdi>
              </span>
            )}
          </>
        ) : !loaded ? (
          <span className="plan-pill-sub">{t('common.loading')}</span>
        ) : subError !== '' ? (
          <span className="plan-pill-name">{t('billing.loadError')}</span>
        ) : (
          <span className="plan-pill-name">{t('billing.noPlan')}</span>
        )}
      </button>

      {open && (
        <div
          className="dialog-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeDialog();
          }}
        >
          <div
            className="dialog upgrade-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={t('billing.dialogTitle')}
            ref={dialogRef}
            tabIndex={-1}
          >
            <div className="dialog-head">
              <span className="dialog-title">{t('billing.dialogTitle')}</span>
              <button type="button" className="btn small ghost" onClick={closeDialog}>
                {t('billing.close')}
              </button>
            </div>

            <div className="cycle-toggle" role="group" aria-label={t('billing.dialogTitle')}>
              <button
                type="button"
                className={cycle === 'monthly' ? 'on' : ''}
                aria-pressed={cycle === 'monthly'}
                onClick={() => setCycle('monthly')}
              >
                {t('billing.monthly')}
              </button>
              <button
                type="button"
                className={cycle === 'yearly' ? 'on' : ''}
                aria-pressed={cycle === 'yearly'}
                onClick={() => setCycle('yearly')}
              >
                {t('billing.yearly')}
              </button>
            </div>

            {plansLoading && <p className="muted">{t('common.loading')}</p>}

            {!plansLoading && plansError !== '' && (
              <div>
                <p className="error" role="alert">{t('billing.subscribeError', { error: plansError })}</p>
                <button type="button" className="btn small ghost" onClick={() => void loadPlans()}>
                  {t('common.refresh')}
                </button>
              </div>
            )}

            {!plansLoading && plansError === '' && dialogError !== '' && (
              <p className="error" role="alert">{dialogError}</p>
            )}

            {!plansLoading && plansError === '' && (
              <div className="plan-grid">
                {plans.map((plan) => (
                  <div className="card plan-card" key={plan.id}>
                    <h3><Ltr>{plan.name}</Ltr></h3>
                    <span className="plan-price">
                      <Ltr>{formatPaisa(cycle === 'monthly' ? plan.monthlyPricePaisa : plan.yearlyPricePaisa)}</Ltr>
                      <span className="muted"> {t(cycle === 'monthly' ? 'billing.perMonth' : 'billing.perYear')}</span>
                    </span>
                    <span className="plan-limit"><bdi>{t('billing.productsLimit', { n: plan.limits?.products ?? 0 })}</bdi></span>
                    <span className="plan-limit"><bdi>{t('billing.staffLimit', { n: plan.limits?.staff ?? 0 })}</bdi></span>
                    <button
                      type="button"
                      className="btn"
                      disabled={isCurrentPlan(plan) || subscribeBusy !== null}
                      onClick={() => void subscribe(plan)}
                    >
                      {isCurrentPlan(plan) ? t('billing.currentPlan') : t('billing.upgrade')}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
