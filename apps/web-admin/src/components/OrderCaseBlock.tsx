import { formatPaisa, formatPktDateTime } from '@clothmarket/shared';
import { Bdi } from '../lib/bidi';
import type { CaseOrder } from '../types';

// adm-16: the order payload inside a dispute case (items/payments/timeline/
// credit notes/customer/shop). AUD-C1-040: money via the shared integer-math
// formatter so figures match the dashboard/receipts.
export default function OrderCaseBlock({ order }: { order: CaseOrder }) {
  const rs = formatPaisa;
  return (
    <div style={{ marginTop: 8 }}>
      <div className="row2" style={{ flexWrap: 'wrap', gap: 10, marginBottom: 8 }}>
        <span className={'badge ' + (order.status === 'cancelled' ? 'muted' : order.status === 'delivered' ? 'ok' : 'info')}>{order.status}</span>
        <span className="small"><Bdi>{order.number}</Bdi></span>
        <span className="small">total {rs(order.totalPaisa)}</span>
        <span className="small">paid {rs(order.paidPaisa)}</span>
        <span className="small">{order.codFlag ? 'COD' : 'prepaid'}</span>
        {order.trackingNo && <span className="small">tracking <Bdi>{order.trackingNo}</Bdi></span>}
        <span className="small">shop <Bdi>{order.shop?.name}</Bdi></span>
      </div>
      {order.customerSnapshot && (
        <p className="small" style={{ margin: '0 0 8px' }}>
          Customer: <Bdi>{order.customerSnapshot.name ?? '—'}</Bdi> · <Bdi>{order.customerSnapshot.phone ?? '—'}</Bdi> · <Bdi>{order.customerSnapshot.address ?? '—'}</Bdi>
        </p>
      )}
      {order.items.length > 0 && (
        <table>
          <thead><tr><th>SKU</th><th>Item</th><th>Qty</th><th>Unit</th><th>Disc</th><th>Tax</th><th>Status</th></tr></thead>
          <tbody>
            {order.items.map((i) => (
              <tr key={i.id}>
                <td className="small"><Bdi>{i.sku}</Bdi></td><td className="small"><Bdi>{i.name}</Bdi></td><td className="small">{i.qty}</td>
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
          Timeline: {order.timeline.map((t) => t.status + (t.at ? ' ' + formatPktDateTime(t.at) : '')).join(' → ')}
        </p>
      )}
    </div>
  );
}
