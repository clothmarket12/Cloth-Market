// SYS4 budget split: the case-history table extracted from ReportsTab.
import { Bdi } from '../lib/bidi';
import { formatPktDateTime } from '@clothmarket/shared';

export function CaseHistoryTable(props: {
  history: Array<{ at: string; actor?: string | null; action: string; reason?: string | null }>;
}) {
  return (
    <div style={{ marginTop: 10 }}>
      <h4 className="small">Case history</h4>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>At</th><th>Actor</th><th>Action</th><th>Reason</th></tr>
          </thead>
          <tbody>
            {props.history.map((h, i) => (
              <tr key={i}>
                <td className="small">{formatPktDateTime(h.at)}</td>
                <td className="small"><Bdi>{h.actor ?? '—'}</Bdi></td>
                <td className="small">{h.action}</td>
                <td className="small"><Bdi>{h.reason ?? ''}</Bdi></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
