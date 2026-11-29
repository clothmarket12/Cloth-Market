import { useCallback, useEffect, useState } from 'react';

/** Screens reachable from the sidebar; the URL contract for ?tab=. */
export type DashboardTab =
  | 'pos'
  | 'catalog'
  | 'customers'
  | 'today'
  | 'orders'
  | 'shipping'
  | 'returns'
  | 'security'
  | 'settings';

const DASHBOARD_TABS: readonly DashboardTab[] = [
  'pos',
  'catalog',
  'customers',
  'today',
  'orders',
  'shipping',
  'returns',
  'security',
  'settings'
];

function tabFromSearch(search: string): DashboardTab {
  const requested = new URLSearchParams(search).get('tab');
  return DASHBOARD_TABS.includes(requested as DashboardTab) ? (requested as DashboardTab) : 'today';
}

/** URL for the given tab; 'today' is canonical and omits ?tab=. Other query
 *  params are preserved (support tokens are scrubbed separately in App.tsx). */
function urlForTab(tab: DashboardTab): string {
  const params = new URLSearchParams(window.location.search);
  if (tab === 'today') params.delete('tab');
  else params.set('tab', tab);
  const query = params.toString();
  return window.location.pathname + (query ? '?' + query : '');
}

/** dash-20: tab state lives in the URL (?tab=) instead of component memory.
 *  Deep links, bookmarks, refresh and browser back/forward all work; unknown
 *  values fall back to 'today'. */
export function useTabRoute(): [DashboardTab, (next: DashboardTab) => void] {
  const [tab, setTab] = useState<DashboardTab>(() => tabFromSearch(window.location.search));

  useEffect(() => {
    const onPop = () => setTab(tabFromSearch(window.location.search));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((next: DashboardTab) => {
    setTab(next);
    const url = urlForTab(next);
    // Re-clicking the active tab must not stack duplicate history entries.
    if (window.location.pathname + window.location.search !== url) {
      window.history.pushState({}, '', url);
    }
  }, []);

  return [tab, navigate];
}
