import { api } from './api';
import type { ShopLifecycleAction } from '../types';

/**
 * SYS2-ADM-001: the five shop lifecycle actions mapped 1:1 to their POST
 * paths, with the server's source-state guards mirrored in the UI and the
 * required reason prompts (suspend is mandatory-reason; reject defaults to
 * the server's own text rather than an empty body).
 */
export async function runShopLifecycleAction(args: {
  id: string;
  action: ShopLifecycleAction;
  name: string;
  askConfirm: (message: string) => Promise<boolean>;
  askPrompt: (message: string, defaultValue: string) => Promise<string | null>;
  setShopBusy: (id: string | null) => void;
  setError: (message: string) => void;
  onSuccess?: () => void | Promise<void>;
}): Promise<void> {
  const { id, action, name, askConfirm, askPrompt, setShopBusy, setError, onSuccess } = args;
  const verb =
    action === 'approve' ? 'Approve'
    : action === 'reject' ? 'Reject'
    : action === 'suspend' ? 'Suspend'
    : action === 'reactivate' ? 'Reactivate'
    : 'Restore';
  const consequence =
    action === 'approve' ? ' The shop goes live immediately.'
    : action === 'reject' ? ' The shop stays offline and the owner is notified.'
    : action === 'reactivate' ? ' The shop becomes live again.'
    : action === 'restore' ? ' The deleted shop is restored and goes live immediately.'
    : '';
  if (!(await askConfirm(verb + ' shop \"' + name + '\"?' + consequence))) {
    return;
  }
  setShopBusy(id);
  try {
    let body: unknown;
    if (action === 'suspend' || action === 'reject') {
      const rawReason = await askPrompt(
        action === 'suspend'
          ? 'Suspension reason (recorded in the audit log):'
          : 'Rejection reason (recorded in the audit log):',
        action === 'reject' ? 'Rejected during onboarding review' : ''
      );
      // F-41: cancelling the prompt returns null — abort instead of applying!
      if (rawReason === null) return;
      const reason = rawReason.trim();
      // adm-14 review fix: an empty suspension reason is rejected — the
      // audit log must record WHY a shop was suspended. A rejection reason
      // is optional server-side; send the server's own default text when
      // the operator clears the pre-filled prompt (never an empty body).
      if (action === 'suspend' && reason === '') {
        setError('A suspension reason is required.');
        return;
      }
      body = { reason: action === 'reject' && reason === '' ? 'Rejected during onboarding review' : reason };
    }
    if (action === 'approve') await api('/admin/shops/' + id + '/approve', 'POST');
    else if (action === 'reject') await api('/admin/shops/' + id + '/reject', 'POST', body);
    else if (action === 'suspend') await api('/admin/shops/' + id + '/suspend', 'POST', body);
    else if (action === 'reactivate') await api('/admin/shops/' + id + '/reactivate', 'POST');
    else await api('/admin/shops/' + id + '/restore', 'POST');
    // adm-13: the list/workspace must reflect the new state immediately —
    // the shell's refresh() re-fetches shops/plans/kpis.
    await onSuccess?.();
    setError('');
  } catch (e) {
    setError(e instanceof Error ? e.message : String(e));
  } finally {
    setShopBusy(null);
  }
}
