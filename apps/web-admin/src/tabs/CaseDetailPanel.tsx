import { Bdi } from '../lib/bidi';
import { formatPaisa, formatPktDateTime } from '../lib/api';
import { shopStatusLabel } from '../lib/shop-status';
import OrderCaseBlock from '../components/OrderCaseBlock';
import { CaseHistoryTable } from './CaseHistoryTable';
import type { AdminReport, ReportDetail } from '../types';

// adm-16: the case-detail panel (extracted from ReportsTab to keep that file
// inside its 400-line budget — ARCH-008). Renders the report header, target
// block (order/product/shop), history and the per-kind action row.
export default function CaseDetailPanel(props: {
  reportDetail: ReportDetail;
  reportBusy: string | null;
  actOnReport: (report: AdminReport, action: 'resolve' | 'dismiss') => Promise<void>;
  ruleOnReport: (ruling: 'ruled_buyer' | 'ruled_shop') => Promise<void>;
  remedyOnReport: (action: 'refund' | 'cancel') => Promise<void>;
  moderateOnReport: (action: 'approve' | 'remove' | 'ban') => Promise<void>;
  onClose: () => void;
}) {
  const { reportDetail, reportBusy, actOnReport, ruleOnReport, remedyOnReport, moderateOnReport, onClose } = props;
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="row2" style={{ alignItems: 'center' }}>
        <h3>Case {reportDetail.id.slice(0, 8)} · {reportDetail.kind} · {reportDetail.targetType} #{reportDetail.targetId}</h3>
        <button className="btn small ghost" onClick={onClose}>Close</button>
      </div>
      <p className="small" style={{ margin: '0 0 8px' }}>
        Reporter: <Bdi>{reportDetail.reporterName || '—'}</Bdi>
        {reportDetail.reporterPhone && <> (<Bdi>{reportDetail.reporterPhone}</Bdi>)</>}
        {' · '}Tenant: <Bdi>{reportDetail.tenantName || reportDetail.tenantId.slice(0, 8)}</Bdi>
      </p>
      <p className="small" style={{ margin: '0 0 8px' }}>“<Bdi>{reportDetail.reason}</Bdi>”</p>
      <p className="small" style={{ margin: '0 0 8px' }}>
        <span className={'badge ' + (reportDetail.status === 'open' ? 'warn' : reportDetail.status === 'resolved' ? 'ok' : 'muted')}>{reportDetail.status}</span>{' '}
        {reportDetail.outcome && <span className="badge info">{reportDetail.outcome}</span>}{' '}
        {reportDetail.remedyPaisa != null && <span className="small">refunded {formatPaisa(reportDetail.remedyPaisa)}</span>}{' '}
        <span className="small" style={{ color: 'var(--muted)' }}>
          created {formatPktDateTime(reportDetail.createdAt)}
          {reportDetail.resolvedAt ? ' · resolved ' + formatPktDateTime(reportDetail.resolvedAt) + (reportDetail.resolvedByName ? ' by ' + reportDetail.resolvedByName : '') : ''}
        </span>
      </p>
      {reportDetail.resolution && <p className="small" style={{ margin: '0 0 8px' }}>Resolution: “<Bdi>{reportDetail.resolution}</Bdi>”</p>}
      {reportDetail.target?.order && <OrderCaseBlock order={reportDetail.target.order} />}
      {reportDetail.target?.product && (
        <div className="small">
          Product: <Bdi>{reportDetail.target.product.name}</Bdi> · status{' '}
          <span className={'badge ' + (reportDetail.target.product.status === 'active' ? 'ok' : 'muted')}>{reportDetail.target.product.status}</span>
          {' · '}variants: {reportDetail.target.product.variants.map((v) => <Bdi key={v.sku}>{v.sku}</Bdi> + ' (' + formatPaisa(v.pricePaisa) + ', stock ' + v.stock + ')').join('; ')}
          {' · '}shop: <Bdi>{reportDetail.target.product.shop?.name ?? '—'}</Bdi>
        </div>
      )}
      {reportDetail.target?.shop && (
        <div className="small">
          Shop: <Bdi>{reportDetail.target.shop.name}</Bdi> (<Bdi>/{reportDetail.target.shop.slug}</Bdi>) · status{' '}
          <span className={'badge ' + (reportDetail.target.shop.status === 'approved' ? 'ok' : 'warn')}>{shopStatusLabel(reportDetail.target.shop.status)}</span>
          {reportDetail.target.shop.suspendedReason && <span style={{ color: 'var(--muted)' }}> — “<Bdi>{reportDetail.target.shop.suspendedReason}</Bdi>”</span>}
        </div>
      )}
      {reportDetail.history.length > 0 && (
        <CaseHistoryTable history={reportDetail.history} />
      )}
      {reportDetail.status === 'open' && (
        <div className="row2" style={{ marginTop: 12 }}>
          {reportDetail.kind === 'dispute' && (
            <>
              <button className="btn small" disabled={reportBusy !== null} onClick={() => void actOnReport(reportDetail, 'resolve')}>Resolve</button>{' '}
              <button className="btn small" disabled={reportBusy !== null} onClick={() => void ruleOnReport('ruled_buyer')}>Rule for buyer</button>{' '}
              <button className="btn small" disabled={reportBusy !== null} onClick={() => void ruleOnReport('ruled_shop')}>Rule for shop</button>{' '}
              {/* SYS4-ADM-001: Refund/Cancel order are order-specific remedies;
                  a dispute can target a product or shop instead, so only offer
                  them when an order target actually exists. */}
              {reportDetail.target?.order ? (
                <>
                  <button className="btn small" disabled={reportBusy !== null} onClick={() => void remedyOnReport('refund')}>Refund</button>{' '}
                  <button className="btn small warn" disabled={reportBusy !== null} onClick={() => void remedyOnReport('cancel')}>Cancel order</button>{' '}
                </>
              ) : (
                <span className="small muted">No order target — refund/cancel unavailable.</span>
              )}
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
  );
}
