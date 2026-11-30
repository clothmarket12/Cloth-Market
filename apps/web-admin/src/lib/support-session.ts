import { api } from './api';
import type { SupportLink, Shop } from '../types';

const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
export const DASHBOARD_ORIGIN = (metaEnv.VITE_DASHBOARD_URL ?? 'http://localhost:3003').replace(/\/$/, '');

/**
 * ADM-007: mint the audited one-time support-session link and open it in a
 * NEW tab synchronously inside the click gesture (popup blockers). When the
 * popup is blocked, surface a copyable one-time link instead of losing the
 * freshly minted (and audited) session.
 */
export async function openSupportDashboardTab(args: {
  shop: Shop;
  tab: string;
  workspaceReason?: string;
  clearSupportLink: () => void;
  setSupportLink: (link: SupportLink) => void;
  setError: (message: string) => void;
}): Promise<void> {
  const { shop, tab, workspaceReason, clearSupportLink, setSupportLink, setError } = args;
  clearSupportLink();
  const preOpened = window.open('about:blank', '_blank');
  if (preOpened) {
    try {
      preOpened.opener = null;
    } catch {
      /* some browsers disallow setting opener on about:blank */
    }
  }
  try {
    const res = (await api('/admin/shops/' + shop.id + '/support-session', 'POST', { reason: workspaceReason ?? 'support access' })) as {
      code: string;
      expires_in: number;
    };
    const url =
      DASHBOARD_ORIGIN +
      '/?support_code=' +
      encodeURIComponent(res.code) +
      '&shop=' +
      encodeURIComponent(shop.slug) +
      '&tab=' +
      tab;
    if (preOpened && !preOpened.closed) {
      preOpened.location.href = url;
    } else {
      setSupportLink({ shopId: shop.id, url, expiresIn: res.expires_in, createdAt: Date.now() });
    }
  } catch (e) {
    try {
      preOpened?.close();
    } catch {
      /* already closed */
    }
    setError(e instanceof Error ? e.message : String(e));
  }
}
