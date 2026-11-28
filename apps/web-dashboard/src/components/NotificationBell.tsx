import { useCallback, useEffect, useRef, useState } from 'react';
import { api, formatPaisa } from '../lib/api';
import { Ltr } from '../lib/bidi';
import { useI18n } from '../lib/i18n';

/**
 * Notification bell + in-app notification center (E12).
 * Builds against the fixed API contract:
 *   GET  /notifications?limit=20   → NotificationItem[]
 *   GET  /notifications/unread-count → { count }
 *   POST /notifications/:id/read   → { id, readAt }
 *   POST /notifications/read-all   → { count }
 */

export interface NotificationItem {
  id: string;
  channel: string;
  template: string;
  payload: Record<string, unknown>;
  status: string;
  readAt: string | null;
  createdAt: string;
}

const POLL_MS = 30_000;
const PANEL_LIMIT = 20;

/** API `template` value → i18n message key (notif.* namespace). */
const TEMPLATE_KEYS: Record<string, string> = {
  sale_completed: 'notif.saleCompleted',
  order_placed: 'notif.orderPlaced',
  order_shipped: 'notif.orderShipped',
  order_delivered: 'notif.orderDelivered',
  order_cancelled: 'notif.orderCancelled',
  return_approved: 'notif.returnApproved',
  return_rejected: 'notif.returnRejected',
  subscription_activated: 'notif.subscriptionActivated',
  subscription_cancelled: 'notif.subscriptionCancelled',
  subscription_payment_pending: 'notif.subscriptionPaymentPending',
  low_stock: 'notif.lowStock',
  pickup_code_issued: 'notif.pickupCodeIssued',
  shop_approved: 'notif.shopApproved',
  shop_rejected: 'notif.shopRejected',
  shop_suspended: 'notif.shopSuspended',
  shop_reactivated: 'notif.shopReactivated',
  dispute_resolved: 'notif.disputeResolved',
  dispute_dismissed: 'notif.disputeDismissed',
  webhook_disabled: 'notif.webhookDisabled'
};

/** Messages that embed a price — rendered inside <bdi> so `{total}` never scrambles in RTL. */
const LTR_MESSAGE_KEYS = new Set(['notif.saleCompleted', 'notif.orderPlaced']);

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** Reduce a payload value to a string var; null/undefined/objects are skipped. */
function toVar(name: string, value: unknown, t: Translate): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // The API sends totals as paise — format them as rupees.
    return name === 'total' ? formatPaisa(value) : String(value);
  }
  if (typeof value === 'string') {
    if (name === 'total' && /^\d+$/.test(value.trim())) return formatPaisa(Number(value));
    if (name === 'resolution') {
      // Reuse the existing status.* dictionary for known resolutions (refund/replace).
      const statusKey = 'status.' + value;
      const translated = t(statusKey);
      return translated === statusKey ? value : translated;
    }
    return value;
  }
  return null;
}

function relativeTime(createdAt: string, t: Translate): string {
  const then = new Date(createdAt).getTime();
  if (!Number.isFinite(then)) return '';
  const minutes = Math.floor((Date.now() - then) / 60_000);
  if (minutes < 1) return t('notif.timeNow');
  if (minutes < 60) return t('notif.timeMin', { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('notif.timeHour', { n: hours });
  return t('notif.timeDay', { n: Math.floor(hours / 24) });
}

/** Current UTC timestamp — module-level so `Date` is not called in the render path. */
function nowIso(): string {
  return new Date().toISOString();
}

async function fetchList(): Promise<NotificationItem[]> {
  return api<NotificationItem[]>(`/notifications?limit=${PANEL_LIMIT}`);
}

async function fetchUnreadCount(): Promise<number> {
  const res = await api<{ count: number }>('/notifications/unread-count');
  return res.count;
}

async function postRead(id: string): Promise<void> {
  await api(`/notifications/${encodeURIComponent(id)}/read`, 'POST');
}

async function postReadAll(): Promise<void> {
  await api('/notifications/read-all', 'POST');
}

export default function NotificationBell() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<NotificationItem[]>([]);  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const bellRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const refreshCount = useCallback(() => {
    fetchUnreadCount()
      .then((count) => setUnread(count))
      .catch(() => {
        // Keep the previous badge value; the panel surfaces errors explicitly.
      });
  }, []);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setItems(await fetchList());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  // Unread badge: refresh on mount + poll every 30s, skipping hidden tabs
  // (cycle-4 perf: no background polling while the tab is invisible).
  useEffect(() => {
    refreshCount();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') refreshCount();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [refreshCount]);

  // Load the list when the panel opens; keep it fresh while open.
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => void loadList(), POLL_MS);
    return () => clearInterval(timer);
  }, [open, loadList]);

  // Initial load is triggered from the click handler, not the effect.
  const togglePanel = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    void loadList();
  };

  // Close on outside pointer press or Escape; return focus to the bell.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && event.target instanceof Node && !wrapRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        bellRef.current?.focus();
        return;
      }
      // Cycle-3 a11y: trap Tab/Shift+Tab inside the open panel.
      if (event.key === 'Tab' && panelRef.current) {
        const focusables = panelRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || !panelRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !panelRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    // Move focus into the panel on open.
    panelRef.current?.focus();
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const markRead = (item: NotificationItem) => {
    if (item.readAt) return;
    const optimisticAt = nowIso();
    // Optimistic: clear the unread styling + decrement the badge immediately.
    setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, readAt: optimisticAt } : it)));
    setUnread((prev) => Math.max(0, prev - 1));
    postRead(item.id)
      .then(() => refreshCount())
      .catch(() => {
        setItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, readAt: null } : it)));
        refreshCount();
      });
  };

  const markAllRead = () => {
    const previous = items;
    const optimisticAt = nowIso();
    setItems((prev) => prev.map((it) => (it.readAt ? it : { ...it, readAt: optimisticAt })));
    setUnread(0);
    postReadAll()
      .then(() => refreshCount())
      .catch(() => {
        setItems(previous);
        refreshCount();
      });
  };

  const unreadCount = Math.max(0, unread);

  return (
    <div className="notif-wrap" ref={wrapRef}>
      <button
        type="button"
        className="side-link notif-bell"
        aria-label={t('notif.bell')}
        aria-haspopup="dialog"
        aria-expanded={open}
        ref={bellRef}
        onClick={togglePanel}
      >
        <span aria-hidden="true">🔔</span>
        <span>{t('notif.bell')}</span>
        {unreadCount > 0 && <span className="notif-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>}
      </button>

      {open && (
        <div
          className="notif-panel"
          role="dialog"
          aria-label={t('notif.title')}
          ref={panelRef}
          tabIndex={-1}
        >
          <div className="notif-head">
            <span className="notif-title">{t('notif.title')}</span>
            <button
              type="button"
              className="btn small ghost"
              onClick={markAllRead}
              disabled={items.length === 0 || items.every((it) => it.readAt)}
            >
              {t('notif.markAllRead')}
            </button>
          </div>
          <div className="notif-list">
            {loading && <p className="muted notif-state">{t('common.loading')}</p>}
            {!loading && error !== '' && (
              <div className="notif-state">
                <p className="error">{t('notif.loadError')}</p>
                <p className="muted">{error}</p>
                <button type="button" className="btn small ghost" onClick={() => void loadList()}>
                  {t('common.refresh')}
                </button>
              </div>
            )}
            {!loading && error === '' && items.length === 0 && (
              <p className="muted notif-state">{t('notif.empty')}</p>
            )}
            {!loading &&
              error === '' &&
              items.map((item) => {
                const key = TEMPLATE_KEYS[item.template];
                if (!key) return null;
                const vars: Record<string, string> = {};
                for (const [name, value] of Object.entries(item.payload)) {
                  const scalar = toVar(name, value, t);
                  if (scalar !== null) vars[name] = scalar;
                }
                const message = t(key, vars);
                const isUnread = !item.readAt;
                return (
                  <button
                    type="button"
                    key={item.id}
                    className={'notif-row' + (isUnread ? ' unread' : '')}
                    onClick={() => markRead(item)}
                  >
                    <span className="notif-msg">{LTR_MESSAGE_KEYS.has(key) ? <Ltr>{message}</Ltr> : message}</span>
                    <span className="notif-time muted">{relativeTime(item.createdAt, t)}</span>
                  </button>
                );
              })}
          </div>
        </div>
      )}
    </div>
  );
}
