import type { ReactElement } from 'react';
import type { Shop, ShopLifecycleAction } from '../types';

/**
 * SYS2-ADM-001: one button per server transition, for the shop LIST rows.
 * Approve only from pending, Suspend only from approved, Reactivate only
 * from suspended, Reject only for pending, Restore only for deleted — the
 * console cannot offer a transition the API rejects with 409
 * INVALID_TRANSITION.
 */
export function ShopRowActions(props: {
  s: Shop;
  shopBusy: string | null;
  act: (id: string, action: ShopLifecycleAction, name: string) => Promise<void>;
}): ReactElement {
  const { s, shopBusy, act } = props;
  const busy = shopBusy === s.id;
  return (
    <>
      <button className="btn small" disabled={shopBusy !== null || s.status !== 'pending'} onClick={() => void act(s.id, 'approve', s.name)}>
        {busy ? 'Working…' : 'Approve'}
      </button>{' '}
      {s.status === 'pending' && (
        <>
          <button className="btn small warn" disabled={shopBusy !== null} onClick={() => void act(s.id, 'reject', s.name)}>
            {busy ? 'Working…' : 'Reject'}
          </button>{' '}
        </>
      )}
      <button className="btn small warn" disabled={shopBusy !== null || s.status !== 'approved'} onClick={() => void act(s.id, 'suspend', s.name)}>
        {busy ? 'Working…' : 'Suspend'}
      </button>{' '}
      <button className="btn small" disabled={shopBusy !== null || s.status !== 'suspended'} onClick={() => void act(s.id, 'reactivate', s.name)}>
        {busy ? 'Working…' : 'Reactivate'}
      </button>{' '}
      {s.status === 'deleted' && (
        <>
          <button className="btn small" disabled={shopBusy !== null} onClick={() => void act(s.id, 'restore', s.name)}>
            {busy ? 'Working…' : 'Restore'}
          </button>{' '}
        </>
      )}
    </>
  );
}
