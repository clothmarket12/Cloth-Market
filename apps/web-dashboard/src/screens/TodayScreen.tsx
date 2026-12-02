import { useCallback, useEffect, useRef, useState } from 'react';
import { api, authenticatedBlobFetch, formatPaisa } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';
import { paymentMethodLabel } from '../lib/labels';

/** Tabs an undone onboarding step can navigate to (fixed API→tab mapping). */
type OnboardTab = 'catalog' | 'shipping' | 'security';

interface OnboardingStep {
  key: 'profile' | 'tax' | 'zones' | 'catalog';
  done: boolean;
}

interface Onboarding {
  complete: boolean;
  steps: OnboardingStep[];
}

/** Canonical checklist order; unknown or missing steps are skipped. */
const ONBOARDING_ORDER: OnboardingStep['key'][] = ['profile', 'tax', 'zones', 'catalog'];

const ONBOARDING_TAB: Record<OnboardingStep['key'], OnboardTab> = {
  profile: 'security',
  tax: 'security',
  zones: 'shipping',
  catalog: 'catalog'
};

const ONBOARDING_LABEL: Record<OnboardingStep['key'], string> = {
  profile: 'onboarding.stepProfile',
  tax: 'onboarding.stepTax',
  zones: 'onboarding.stepZones',
  catalog: 'onboarding.stepCatalog'
};

const ONBOARDING_HINT: Record<OnboardingStep['key'], string> = {
  profile: 'onboarding.hintProfile',
  tax: 'onboarding.hintTax',
  zones: 'onboarding.hintZones',
  catalog: 'onboarding.hintCatalog'
};

interface Kpis {
  salesPaisa: number;
  orders: number;
  avgOrderPaisa: number;
  refundsPaisa: number;
  lowStockCount: number;
  lowStockItems: { sku: string; stock: number; threshold: number; productName: string }[];
  paymentMix: Record<string, number>;
}

interface TrendPoint {
  date: string;
  salesPaisa: number;
  orders: number;
}

type ExportJob = 'sales-csv' | 'sales-pdf' | 'statement-csv' | 'statement-pdf';

const EXPORT_JOBS: Record<ExportJob, { endpoint: 'sales' | 'statements'; format: 'csv' | 'pdf'; fallback: string }> = {
  'sales-csv': { endpoint: 'sales', format: 'csv', fallback: 'sales-report.csv' },
  'sales-pdf': { endpoint: 'sales', format: 'pdf', fallback: 'sales-report.pdf' },
  'statement-csv': { endpoint: 'statements', format: 'csv', fallback: 'payment-statement.csv' },
  'statement-pdf': { endpoint: 'statements', format: 'pdf', fallback: 'payment-statement.pdf' }
};

/** Pull a safe filename from Content-Disposition, else fall back. */
function filenameFromDisposition(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback;
  // filename="sales-report.csv" or filename*=UTF-8''sales-report.pdf
  const match = /filename\*?=(?:UTF-8''|")?([^";]+)"?/i.exec(disposition);
  const name = match?.[1]?.trim();
  if (!name || name.includes('/') || name.includes('\\')) return fallback;
  return name;
}

interface OnboardingCardProps {
  data: Onboarding | null;
  onNavigate?: (tab: OnboardTab) => void;
}

/**
 * Setup checklist shown above the KPI cards. Renders nothing when onboarding
 * is complete (or unavailable); undone rows are buttons that jump to the tab
 * where the step can be fixed.
 */
function OnboardingCard({ data, onNavigate }: OnboardingCardProps) {
  const { t } = useI18n();
  if (!data || data.complete) return null;

  const steps = ONBOARDING_ORDER.map((key) => data.steps.find((s) => s.key === key)).filter((s): s is OnboardingStep => Boolean(s));
  if (steps.length === 0) return null;

  const doneCount = steps.filter((s) => s.done).length;

  return (
    <section className="card onboard" aria-label={t('onboarding.title')}>
      <div className="onboard-head">
        <h3>{t('onboarding.title')}</h3>
        <span className="muted">
          <Ltr>{t('onboarding.incomplete', { done: String(doneCount), total: String(steps.length) })}</Ltr>
        </span>
      </div>
      <ul className="onboard-list">
        {steps.map((step) => {
          const label = t(ONBOARDING_LABEL[step.key]);
          const mark = (
            <span
              className={step.done ? 'onboard-mark done' : 'onboard-mark todo'}
              role="img"
              aria-label={step.done ? t('onboarding.done') : t('onboarding.pending')}
            >
              {step.done ? '✓' : '○'}
            </span>
          );
          if (!step.done && onNavigate) {
            return (
              <li key={step.key}>
                <button type="button" className="onboard-row todo" onClick={() => onNavigate(ONBOARDING_TAB[step.key])}>
                  {mark}
                  <span className="onboard-text">
                    <span className="onboard-label">{label}</span>
                    <span className="muted">{t(ONBOARDING_HINT[step.key])}</span>
                  </span>
                  <span className="onboard-arrow" aria-hidden="true">→</span>
                </button>
              </li>
            );
          }
          return (
            <li key={step.key}>
              <div className="onboard-row">
                {mark}
                <span className="onboard-text">
                  <span className="onboard-label">{label}</span>
                  {!step.done && <span className="muted">{t(ONBOARDING_HINT[step.key])}</span>}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

interface TodayScreenProps {
  /** Navigate to a tab from the onboarding checklist (App owns tab state).
   *  The optional params carry tab-specific filters — the low-stock KPI card
   *  and low-stock rows drill into the catalog with { low: '1' } (6.6). */
  onNavigate?: (tab: OnboardTab, params?: Record<string, string>) => void;
}

export default function TodayScreen({ onNavigate }: TodayScreenProps) {
  const { t } = useI18n();
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [trend, setTrend] = useState<TrendPoint[]>([]);
  const [error, setError] = useState('');
  // AUD-C1-046: retryable KPI/trend load — the error state offers a Retry
  // button instead of replacing the whole Today hub with a bare paragraph.
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState<ExportJob | null>(null);
  const [exportError, setExportError] = useState('');
  const [onboarding, setOnboarding] = useState<Onboarding | null>(null);
  // Cycle-3 fix: ignore stale results after unmount / superseded retries.
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError('');
    try {
      const [k, tr] = await Promise.all([
        api<Kpis>('/dashboard/kpis'),
        api<TrendPoint[]>('/reports/sales/trend?days=14')
      ]);
      if (requestId.current !== id) return;
      setKpis(k);
      setTrend(tr);
    } catch (e: unknown) {
      if (requestId.current !== id) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (requestId.current === id) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on mount (sets the loading flag)
    void load();
    return () => {
      requestId.current += 1;
    };
  }, [load]);

  // Onboarding checklist — fetched independently from the KPIs so a missing or
  // failing endpoint never blocks the Today screen. App.tsx unmounts this
  // screen when another tab is selected, so this mount effect also runs
  // whenever the screen becomes visible again.
  useEffect(() => {
    let active = true;
    api<Onboarding>('/shop/onboarding')
      .then((o) => {
        if (active) setOnboarding(o);
      })
      .catch(() => {
        // The checklist is a helper card — hide it quietly on failure.
      });
    return () => {
      active = false;
    };
  }, []);

  // Both the sales and statement reports use the API default (PKT today window), so
  // the exports omit from/to and let the backend default the same window.
  const exportReport = async (job: ExportJob) => {
    if (exporting) return;
    setExporting(job);
    setExportError('');
    try {
      const { endpoint, format, fallback } = EXPORT_JOBS[job];
      const res = await authenticatedBlobFetch(`/reports/${endpoint}?format=${format}`);
      if (!res.ok) {
        let message = res.statusText;
        try {
          const json = (await res.json()) as { message?: string; title?: string };
          message = json.message ?? json.title ?? message;
        } catch {
          // non-JSON error body — keep statusText
        }
        throw new Error(message || 'HTTP ' + res.status);
      }
      const blob = await res.blob();
      const filename = filenameFromDisposition(res.headers.get('content-disposition'), fallback);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (e: unknown) {
      setExportError(t('today.exportError', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setExporting(null);
    }
  };

  if (!kpis)
    return (
      <div>
        <h2>{t('today.title')}</h2>
        <OnboardingCard data={onboarding} onNavigate={onNavigate} />
        {error && (
          <div className="card" style={{ marginBottom: 12 }}>
            <p className="error" role="alert" style={{ marginTop: 0 }}>
              {error}
            </p>
            <button type="button" className="btn small" onClick={() => void load()} disabled={loading}>
              {t('common.retry')}
            </button>
          </div>
        )}
        {loading && (
          <div className="grid">
            {Array.from({ length: 5 }).map((_, i) => (
              <div className="card" key={i}>
                <div className="sk" style={{ height: 13, width: '55%' }} />
                <div className="sk kpi-skel" />
              </div>
            ))}
          </div>
        )}
      </div>
    );

  // 6.6 low-stock drill-down: the low-stock KPI card and each low-stock row
  // navigate to the catalog tab with the low-stock-only filter (?low=1).
  const cards = [
    { label: t('today.salesToday'), value: formatPaisa(kpis.salesPaisa) },
    { label: t('today.orders'), value: String(kpis.orders) },
    { label: t('today.avgOrder'), value: formatPaisa(kpis.avgOrderPaisa) },
    { label: t('today.lowStockItems'), value: String(kpis.lowStockCount), warn: kpis.lowStockCount > 0, drill: true },
    { label: t('today.refunds'), value: formatPaisa(kpis.refundsPaisa) }
  ];

  return (
    <div>
      <h2>{t('today.title')}</h2>
      <OnboardingCard data={onboarding} onNavigate={onNavigate} />
      <div className="grid">
        {cards.map((c) => {
          if (c.drill && onNavigate) {
            return (
              <button
                type="button"
                key={c.label}
                className="card kpi-drill"
                aria-label={t('today.viewLowStock')}
                onClick={() => onNavigate('catalog', { low: '1' })}
              >
                <span className="muted">{c.label}</span>
                <span className={'kpi' + (c.warn ? ' warn' : '')}><Ltr>{c.value}</Ltr></span>
              </button>
            );
          }
          return (
            <div className="card" key={c.label}>
              <span className="muted">{c.label}</span>
              <span className={'kpi' + (c.warn ? ' warn' : '')}><Ltr>{c.value}</Ltr></span>
            </div>
          );
        })}
      </div>
      <h3>{t('today.lowStock')}</h3>
      {kpis.lowStockItems.length === 0 && <p className="muted">{t('today.allStockedUp')}</p>}
      {kpis.lowStockItems.map((i) => {
        const inner = (
          <>
            <span>
              <strong>{i.productName}</strong> · {i.sku}
            </span>
            <span className={'kpi warn'}>
              {t('today.stockLeft', { stock: String(i.stock), threshold: String(i.threshold) })}
            </span>
          </>
        );
        return onNavigate ? (
          <button
            type="button"
            key={i.sku}
            className="line low-drill"
            aria-label={t('today.viewLowStock')}
            onClick={() => onNavigate('catalog', { low: '1' })}
          >
            {inner}
          </button>
        ) : (
          <div className="line" key={i.sku}>
            {inner}
          </div>
        );
      })}
      <h3>{t('today.paymentMix')}</h3>
      {Object.entries(kpis.paymentMix).map(([method, paisa]) => (
        <div className="line" key={method}>
          <span>{paymentMethodLabel(t, method)}</span>
          <strong><Ltr>{formatPaisa(paisa)}</Ltr></strong>
        </div>
      ))}
      {trend.length > 0 && (
        <>
          <h3>{t('today.salesTrend', { days: String(trend.length) })}</h3>
          <div className="bars">
            {trend.map((p) => {
              const max = Math.max(...trend.map((x) => x.salesPaisa), 1);
              const h = Math.max(4, Math.round((p.salesPaisa / max) * 120));
              return (
                <div className="bar-col" key={p.date}>
                  <div
                    className="bar"
                    style={{ height: h }}
                    title={t('today.barTitle', { date: p.date, sales: formatPaisa(p.salesPaisa), orders: String(p.orders) })}
                  />
                  <span className="bar-label">{p.date.slice(5).replace('-', '/')}</span>
                </div>
              );
            })}
          </div>
        </>
      )}
      <div className="exports">
        <div className="export-group">
          <span className="export-label">{t('today.salesExportGroup')}</span>
          <div className="row2">
            <button
              type="button"
              className="btn small ghost"
              onClick={() => void exportReport('sales-csv')}
              disabled={exporting !== null}
              aria-busy={exporting === 'sales-csv'}
            >
              {t('today.exportCsv')}
            </button>
            <button
              type="button"
              className="btn small ghost"
              onClick={() => void exportReport('sales-pdf')}
              disabled={exporting !== null}
              aria-busy={exporting === 'sales-pdf'}
            >
              {t('today.exportPdf')}
            </button>
          </div>
        </div>
        <div className="export-group">
          <span className="export-label">{t('today.statementExportGroup')}</span>
          <div className="row2">
            <button
              type="button"
              className="btn small ghost"
              onClick={() => void exportReport('statement-csv')}
              disabled={exporting !== null}
              aria-busy={exporting === 'statement-csv'}
            >
              {t('today.statementCsv')}
            </button>
            <button
              type="button"
              className="btn small ghost"
              onClick={() => void exportReport('statement-pdf')}
              disabled={exporting !== null}
              aria-busy={exporting === 'statement-pdf'}
            >
              {t('today.statementPdf')}
            </button>
          </div>
        </div>
      </div>
      {exportError && (
        <p className="error" role="alert" style={{ marginTop: 8 }}>
          {exportError}
        </p>
      )}
    </div>
  );
}
