import { useEffect, useState } from 'react';
import { API, api, formatPaisa, getAuthHeaders } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';

interface Kpis {
  sales_paisa: number;
  orders: number;
  avg_order_paisa: number;
  refunds_paisa: number;
  low_stock_count: number;
  low_stock_items: { sku: string; stock: number; threshold: number; product_name: string }[];
  payment_mix: Record<string, number>;
}

interface TrendPoint {
  date: string;
  sales_paisa: number;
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

export default function TodayScreen() {
  const { t } = useI18n();
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [trend, setTrend] = useState<TrendPoint[]>([]);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState<ExportJob | null>(null);
  const [exportError, setExportError] = useState('');

  useEffect(() => {
    Promise.all([api<Kpis>('/dashboard/kpis'), api<TrendPoint[]>('/reports/sales/trend?days=14')])
      .then(([k, t]) => {
        setKpis(k);
        setTrend(t);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  // Both the sales and statement reports use the API default (PKT today window), so
  // the exports omit from/to and let the backend default the same window.
  const exportReport = async (job: ExportJob) => {
    if (exporting) return;
    setExporting(job);
    setExportError('');
    try {
      const { endpoint, format, fallback } = EXPORT_JOBS[job];
      const res = await fetch(`${API}/reports/${endpoint}?format=${format}`, { headers: getAuthHeaders() });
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

  if (error) return <p className="error">{error}</p>;
  if (!kpis)
    return (
      <div>
        <h2>{t('today.title')}</h2>
        <div className="grid">
          {Array.from({ length: 5 }).map((_, i) => (
            <div className="card" key={i}>
              <div className="sk" style={{ height: 13, width: '55%' }} />
              <div className="sk kpi-skel" />
            </div>
          ))}
        </div>
      </div>
    );

  const cards = [
    { label: t('today.salesToday'), value: formatPaisa(kpis.sales_paisa) },
    { label: t('today.orders'), value: String(kpis.orders) },
    { label: t('today.avgOrder'), value: formatPaisa(kpis.avg_order_paisa) },
    { label: t('today.lowStockItems'), value: String(kpis.low_stock_count), warn: kpis.low_stock_count > 0 },
    { label: t('today.refunds'), value: formatPaisa(kpis.refunds_paisa) }
  ];

  return (
    <div>
      <h2>{t('today.title')}</h2>
      <div className="grid">
        {cards.map((c) => (
          <div className="card" key={c.label}>
            <span className="muted">{c.label}</span>
            <span className={'kpi' + (c.warn ? ' warn' : '')}><Ltr>{c.value}</Ltr></span>
          </div>
        ))}
      </div>
      <h3>{t('today.lowStock')}</h3>
      {kpis.low_stock_items.length === 0 && <p className="muted">{t('today.allStockedUp')}</p>}
      {kpis.low_stock_items.map((i) => (
        <div className="line" key={i.sku}>
          <span>
            <strong>{i.product_name}</strong> · {i.sku}
          </span>
          <span className={'kpi warn'}>
            {t('today.stockLeft', { stock: String(i.stock), threshold: String(i.threshold) })}
          </span>
        </div>
      ))}
      <h3>{t('today.paymentMix')}</h3>
      {Object.entries(kpis.payment_mix).map(([method, paisa]) => (
        <div className="line" key={method}>
          <span>{method}</span>
          <strong><Ltr>{formatPaisa(paisa)}</Ltr></strong>
        </div>
      ))}
      {trend.length > 0 && (
        <>
          <h3>{t('today.salesTrend', { days: String(trend.length) })}</h3>
          <div className="bars">
            {trend.map((p) => {
              const max = Math.max(...trend.map((x) => x.sales_paisa), 1);
              const h = Math.max(4, Math.round((p.sales_paisa / max) * 120));
              return (
                <div className="bar-col" key={p.date}>
                  <div
                    className="bar"
                    style={{ height: h }}
                    title={t('today.barTitle', { date: p.date, sales: formatPaisa(p.sales_paisa), orders: String(p.orders) })}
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
