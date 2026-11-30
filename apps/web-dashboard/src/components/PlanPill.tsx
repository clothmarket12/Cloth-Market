import { useCallback, useEffect, useRef, useState } from 'react';
import { formatPktDateTime } from '@clothmarket/shared';
import { api, formatPaisa } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';
import { getSessionRole } from '../lib/role';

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
  status: 'trial' | 'active' | 'dunning' | 'suspended' | 'cancelled' | 'pending_payment';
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

async function postSubscribe(planId: string, cycle: Cycle, paymentRef?: string): Promise<BillingSubscription> {
  return api<BillingSubscription>('/subscriptions/subscribe', 'POST', {
    plan_id: planId,
    cycle,
    ...(paymentRef ? { payment_ref: paymentRef } : {})
  });
}

async function postCancel(reason: string): Promise<BillingSubscription> {
  return api<BillingSubscription>('/subscriptions/cancel', 'POST', { reason });
}

/** Ceil remaining trial time to whole days, clamped at 0. */
function trialDaysLeft(currentPeriodEnd: string, nowMs: number): number {
  const endMs = new Date(currentPeriodEnd).getTime();
  if (!Number.isFinite(endMs)) return 0;
  return Math.max(0, Math.ceil((endMs - nowMs) / DAY_MS));
}

export default function PlanPill() {
  const { t } = useI18n();
  // cs-06: plan/subscription mutations are OwnerGuard; the pill stays
  // informational for manager/staff/scoped sessions (no dialog).
  const { canMutate } = getSessionRole();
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
  const [payingFor, setPayingFor] = useState<BillingPlan | null>(null);
  const [paymentRef, setPaymentRef] = useState('');
  const [refError, setRefError] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelBusy, setCancelBusy] = useState(false);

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
    // dash-08: reopening the dialog starts clean.
    setPayingFor(null);
    setCancelOpen(false);
    pillRef.current?.focus();
  };

  const openUpgrade = () => {
    setOpen(true);
    refreshSubscription();
    void loadPlans();
  };

  const planPrice = (plan: BillingPlan) =>
    cycle === 'monthly' ? plan.monthlyPricePaisa : plan.yearlyPricePaisa;

  const subscribe = async (plan: BillingPlan, paymentRef?: string) => {
    setSubscribeBusy(plan.id);
    setDialogError('');
    try {
      const sub = await postSubscribe(plan.id, cycle, paymentRef);
      setPayingFor(null);
      setPaymentRef('');
      setRefError(false);
      setOpen(false);
      refreshSubscription();
      setNotice(
        sub.status === 'pending_payment'
          ? t('billing.pendingSuccess', { plan: plan.name })
          : t('billing.subscribeSuccess', { plan: plan.name })
      );
    } catch (e) {
      const err = e as { code?: string; message?: string };
      setDialogError(
        err.code === 'PAYMENT_REF_REQUIRED'
          ? t('billing.paymentRefRequired')
          : err.code === 'PAYMENT_REQUIRED'
            ? t('billing.paymentRequiredCopy')
            : t('billing.subscribeError', { error: err.message ?? String(e) })
      );
    } finally {
      setSubscribeBusy(null);
    }
  };

  const startPayment = (plan: BillingPlan) => {
    setRefError(false);
    setDialogError('');
    setPayingFor(plan);
  };

  const submitPayment = (plan: BillingPlan) => {
    const ref = paymentRef.trim();
    if (ref.length < 4) {
      setRefError(true);
      return;
    }
    void subscribe(plan, ref);
  };

  const cancelSubscription = async () => {
    setCancelBusy(true);
    setDialogError('');
    try {
      await postCancel(cancelReason.trim());
      setCancelOpen(false);
      setCancelReason('');
      refreshSubscription();
      setNotice(t('billing.cancelSuccess', { plan: subscription?.planName ?? '' }));
    } catch (e) {
      const err = e as { message?: string };
      setDialogError(t('billing.cancelError', { error: err.message ?? String(e) }));
    } finally {
      setCancelBusy(false);
    }
  };

  const isCurrentPlan = (plan: BillingPlan) => subscription !== null && subscription.planId === plan.id && subscription.cycle === cycle;

  const isPendingPlan = (plan: BillingPlan) =>
    subscription !== null && subscription.status === 'pending_payment' && subscription.planId === plan.id;

  const planButtonLabel = (plan: BillingPlan): string => {
    if (isPendingPlan(plan)) return t('billing.pendingVerification');
    if (isCurrentPlan(plan)) return t('billing.currentPlan');
    if (planPrice(plan) === 0 && subscription !== null) return t('billing.switch');
    return t('billing.upgrade');
  };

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
        {...(canMutate ? { 'aria-haspopup': 'dialog' as const, 'aria-expanded': open } : {})}
        ref={pillRef}
        onClick={canMutate ? openUpgrade : undefined}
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
            {subscription.status === 'pending_payment' && (
              <span className="plan-pill-sub">
                <bdi>{t('billing.pendingVerification')}</bdi>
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
                      disabled={isCurrentPlan(plan) || isPendingPlan(plan) || subscribeBusy !== null}
                      onClick={() =>
                        planPrice(plan) > 0 ? startPayment(plan) : void subscribe(plan)
                      }
                    >
                      {planButtonLabel(plan)}
                    </button>
                  </div>
                ))}
              </div>
            )}

            {!plansLoading && plansError === '' && payingFor !== null && (
              <div className="card pay-step" role="group" aria-label={t('billing.paymentTitle', { plan: payingFor.name })}>
                <h3>{t('billing.paymentTitle', { plan: payingFor.name })}</h3>
                <span className="plan-price">
                  <Ltr>{formatPaisa(planPrice(payingFor))}</Ltr>
                  <span className="muted"> {t(cycle === 'monthly' ? 'billing.perMonth' : 'billing.perYear')}</span>
                </span>
                <p className="small muted">{t('billing.paymentRefHint', { plan: payingFor.name })}</p>
                <label htmlFor="payment-ref">{t('billing.paymentRefLabel')}</label>
                <input
                  id="payment-ref"
                  value={paymentRef}
                  autoComplete="off"
                  onChange={(e) => {
                    setPaymentRef(e.target.value);
                    if (e.target.value.trim().length >= 4) setRefError(false);
                  }}
                />
                {refError && <p className="error" role="alert">{t('billing.paymentRefRequired')}</p>}
                <div className="row2">
                  <button type="button" className="btn" disabled={subscribeBusy !== null} onClick={() => submitPayment(payingFor)}>
                    {t('billing.submitForActivation')}
                  </button>
                  <button
                    type="button"
                    className="btn small ghost"
                    onClick={() => {
                      setPayingFor(null);
                      setPaymentRef('');
                      setRefError(false);
                    }}
                  >
                    {t('billing.backToPlans')}
                  </button>
                </div>
              </div>
            )}

            {!plansLoading && plansError === '' && subscription !== null && subscription.status !== 'cancelled' && subscription.status !== 'suspended' && (
              <div className="cancel-section">
                {cancelOpen ? (
                  <>
                    <p className="error" role="alert">
                      {subscription.status === 'pending_payment'
                        ? t('billing.cancelPendingConfirm', { plan: subscription.planName })
                        : t('billing.cancelConfirm', {
                            plan: subscription.planName,
                            until: formatPktDateTime(subscription.currentPeriodEnd)
                          })}
                    </p>
                    <label htmlFor="cancel-reason">{t('billing.cancelReasonLabel')}</label>
                    <input id="cancel-reason" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
                    <div className="row2">
                      <button type="button" className="btn danger" disabled={cancelBusy} onClick={() => void cancelSubscription()}>
                        {t('billing.confirmCancel')}
                      </button>
                      <button type="button" className="btn small ghost" disabled={cancelBusy} onClick={() => setCancelOpen(false)}>
                        {t('billing.keepPlan')}
                      </button>
                    </div>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn danger ghost"
                    onClick={() => {
                      setCancelOpen(true);
                      setCancelReason('');
                    }}
                  >
                    {t('billing.cancelAction')}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
