import { useEffect, useState } from 'react';
import type { SupportLink } from '../types';

export function useRemainingSeconds(expiresAt: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (expiresAt === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [expiresAt]);
  return expiresAt === null ? 0 : Math.max(0, Math.ceil((expiresAt - now) / 1000));
}

/** ADM-007: popup-blocked fallback — the minted link stays usable manually. */
export function SupportLinkNotice({ link, onDismiss }: { link: SupportLink; onDismiss: () => void }) {
  const [msg, setMsg] = useState('');
  const remaining = useRemainingSeconds(link.createdAt + link.expiresIn * 1000);
  const expired = remaining <= 0;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link.url);
      setMsg('Link copied.');
    } catch {
      setMsg('Copy failed — select the link text and copy it manually.');
    }
  };

  return (
    <div className="notice info" style={{ marginBottom: 14 }}>
      <div style={{ flex: 1, minWidth: 240 }}>
        <div className="small">
          <b aria-live="polite">
            {expired ? 'One-time support link expired' : 'Your browser blocked the dashboard tab'}
          </b>
        </div>
        <div className="small" style={{ marginTop: 4 }}>
          {expired
            ? 'Click a dashboard tab above to mint a fresh audited link.'
            : `Open this one-time link within ${remaining}s.`}
        </div>
        <div style={{ marginTop: 6 }}>
          <code className="small" style={{ wordBreak: 'break-all' }}>{link.url}</code>
        </div>
        {msg && <div className="small" style={{ marginTop: 6 }}>{msg}</div>}
      </div>
      <div className="row2" style={{ gap: 8, flexShrink: 0 }}>
        {!expired && (
          <>
            <a className="btn small" href={link.url} target="_blank" rel="noreferrer">Open link</a>
            <button className="btn small ghost" onClick={() => void copy()}>Copy support link</button>
          </>
        )}
        <button className="btn small ghost" onClick={onDismiss}>Dismiss</button>
      </div>
    </div>
  );
}
