import { useCallback, useEffect, useState } from 'react';
import { formatPktDateTime } from '@clothmarket/shared';
import { api, authenticatedBlobFetch, formatPaisa } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';

/** Rows shown in the COD reconciliation table (latest first, capped). */
const MAX_ROWS = 20;
/** Fixed filename for the CSV download (E8 contract). */
const CSV_FILENAME = 'cod-reconciliation.csv';

interface CodRow {
  order_number: string;
  source: string;
  date: string;
  total_paisa: number;
  collected_paisa: number;
  refunds_paisa?: number;
  outstanding_paisa: number;
  status: 'collected' | 'outstanding';
}

interface CodTotals {
  orders: number;
  total_paisa: number;
  collected_paisa: number;
  // SYS4-XSYS-004: the API now surfaces refunds on the COD report — net
  // collected = collected - refunds. Absent on older API responses.
  refunds_paisa?: number;
  outstanding_paisa: number;
}

interface CodReport {
  data: CodRow[];
  totals: CodTotals;
}

/** Render a backend date in the platform PKT timezone (AUD-C2-025); keep the
 *  raw value if it is not parseable. */
function formatDate(value: string): string {
  return formatPktDateTime(value) || value;
}

interface CodSummaryProps {
  /** Bump after zone mutations so COD totals (delivery charges) refresh. */
  refreshKey: number;
}

/**
 * COD reconciliation summary widget (E8). Self-contained: fetches on mount and
 * whenever `refreshKey` changes; failures render a muted inline error with a
 * retry button instead of the screen-level error banner.
 */
export default function CodSummary({ refreshKey }: CodSummaryProps) {
  const { t } = useI18n();
  const [report, setReport] = useState<CodReport | null>(null);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');

  const load = useCallback(() => {
    api<CodReport>('/reports/cod')
      .then((r) => {
        setReport(r);
        setError('');
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  // Authenticated blob download — a raw <a href> cannot attach the Authorization
  // header, so fetch the CSV ourselves and trigger the save client-side.
  const exportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    setExportError('');
    try {
      const res = await authenticatedBlobFetch('/reports/cod?format=csv');
      if (!res.ok) {
        // Surface the API's message (e.g. REPORT_TOO_LARGE) like TodayScreen;
        // fall back to the bare status when the body is not JSON.
        let message = res.statusText;
        try {
          const json = (await res.json()) as { message?: string };
          message = json.message ?? message;
        } catch {
          // non-JSON error body — keep statusText
        }
        throw new Error(message || 'HTTP ' + res.status);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = CSV_FILENAME;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (e: unknown) {
      setExportError(t('cod.exportError', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setExporting(false);
    }
  };

  const rows = report ? report.data.slice(0, MAX_ROWS) : [];
  const capped = report ? report.data.length > MAX_ROWS : false;

  return (
    <section className="card cod-summary" aria-label={t('cod.title')}>
      <div className="cod-head">
        <h3>{t('cod.title')}</h3>
        <div className="cod-actions">
          <button type="button" className="btn small" disabled={exporting} onClick={() => void exportCsv()}>
            {exporting ? t('common.loading') : t('cod.exportCsv')}
          </button>
          <button type="button" className="btn small ghost" aria-label={t('common.refresh')} onClick={() => void load()}>
            ↻
          </button>
        </div>
      </div>

      {exportError && <p className="muted cod-export-error">{exportError}</p>}

      {error ? (
        <div className="cod-error">
          <span className="muted">{t('cod.loadError')}</span>
          <button type="button" className="btn small ghost" onClick={() => void load()}>
            {t('cod.retry')}
          </button>
        </div>
      ) : report ? (
        <>
          <div className="grid cod-kpis">
            <div className="cod-kpi">
              <span className="muted">{t('cod.orders')}</span>
              <span className="kpi"><Ltr>{String(report.totals.orders)}</Ltr></span>
            </div>
            <div className="cod-kpi">
              <span className="muted">{t('cod.total')}</span>
              <span className="kpi"><Ltr>{formatPaisa(report.totals.total_paisa)}</Ltr></span>
            </div>
            <div className="cod-kpi">
              <span className="muted">{t('cod.collected')}</span>
              <span className="kpi ok"><Ltr>{formatPaisa(report.totals.collected_paisa)}</Ltr></span>
            </div>
            {typeof report.totals.refunds_paisa === 'number' && report.totals.refunds_paisa > 0 && (
              <div className="cod-kpi">
                <span className="muted">{t('cod.refunds')}</span>
                <span className="kpi"><Ltr>{formatPaisa(report.totals.refunds_paisa)}</Ltr></span>
              </div>
            )}
            <div className="cod-kpi">
              <span className="muted">{t('cod.outstanding')}</span>
              <span className="kpi warn"><Ltr>{formatPaisa(report.totals.outstanding_paisa)}</Ltr></span>
            </div>
          </div>

          {rows.length === 0 ? (
            <p className="muted">{t('cod.empty')}</p>
          ) : (
            <>
              <div className="cod-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>{t('cod.colNumber')}</th>
                      <th>{t('cod.colDate')}</th>
                      <th>{t('cod.total')}</th>
                      <th>{t('cod.collected')}</th>
                      <th>{t('cod.refunds')}</th>
                      <th>{t('cod.outstanding')}</th>
                      <th>{t('cod.colStatus')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.order_number}>
                        <td><Ltr>{r.order_number}</Ltr></td>
                        <td><Ltr>{formatDate(r.date)}</Ltr></td>
                        <td><Ltr>{formatPaisa(r.total_paisa)}</Ltr></td>
                        <td><Ltr>{formatPaisa(r.collected_paisa)}</Ltr></td>
                        <td><Ltr>{formatPaisa(r.refunds_paisa ?? 0)}</Ltr></td>
                        <td><Ltr>{formatPaisa(r.outstanding_paisa)}</Ltr></td>
                        <td>
                          <span className={'badge ' + (r.status === 'collected' ? 'ok' : 'warn')}>
                            {r.status === 'collected' ? t('cod.statusCollected') : t('cod.statusOutstanding')}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {capped && (
                <p className="muted cod-capped"><Ltr>{t('cod.showingLatest', { n: String(MAX_ROWS) })}</Ltr></p>
              )}
            </>
          )}
        </>
      ) : (
        <div className="grid">
          {Array.from({ length: 4 }).map((_, i) => (
            <div className="card" key={i}>
              <div className="sk" style={{ height: 12, width: '55%' }} />
              <div className="sk kpi-skel" />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
