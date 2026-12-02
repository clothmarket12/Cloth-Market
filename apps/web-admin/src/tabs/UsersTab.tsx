import { useCallback, useEffect, useState } from 'react';
import { formatPktDateTime } from '@clothmarket/shared';
import { api } from '../lib/api';
import { Bdi } from '../lib/bidi';
import { getStoredAdminUserId } from '../lib/session';
import type { AdminUser, AdminUsersMeta, AdminUsersResponse } from '../types';

// Users tab (ARCH-008): search, list, and block/unblock of platform users.
// Owns its list state + loader; the loader registers with the shell's
// Refresh button via registerReload.
export default function UsersTab(props: {
  setError: (message: string) => void;
  askConfirm: (message: string) => Promise<boolean>;
  registerReload: (fn: () => void | Promise<void>) => () => void;
}) {
  const { setError, askConfirm, registerReload } = props;
  // SYS4-ADM-002: the signed-in operator's own row must not offer a Block action
  // the server rejects with CANNOT_BLOCK_SELF. The admin JWT's `sub` claim is the
  // caller's user UUID (matches AdminUser.id).
  const selfUserId = getStoredAdminUserId();
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [usersMeta, setUsersMeta] = useState<AdminUsersMeta>({ page: 1, page_size: 20, total: 0 });
  const [usersLoading, setUsersLoading] = useState(false);
  const [userInput, setUserInput] = useState('');
  const [userQuery, setUserQuery] = useState('');
  const [userPage, setUserPage] = useState(1);

  // Users tab — debounced search (~300ms) or Enter applies immediately; both reset to page 1.
  useEffect(() => {
    const t = window.setTimeout(() => {
      setUserQuery(userInput);
      setUserPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [userInput]);

  const applyUserSearch = () => {
    setUserQuery(userInput);
    setUserPage(1);
  };

  const loadUsers = useCallback(async () => {
    setUsersLoading(true);
    try {
      const qs = '?search=' + encodeURIComponent(userQuery) + '&page=' + userPage + '&page_size=20';
      const res = (await api('/admin/users' + qs)) as AdminUsersResponse;
      setUsers(res.data);
      setUsersMeta(res.meta);
      setError('');
    } catch (e) {
      setUsers(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setUsersLoading(false);
    }
  }, [userQuery, userPage, setError]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- async fetch kicked off on tab mount
    void loadUsers();
  }, [loadUsers]);

  useEffect(() => registerReload(loadUsers), [registerReload, loadUsers]);

  const setUserStatus = async (user: AdminUser, status: 'active' | 'blocked') => {
    const verb = status === 'blocked' ? 'Block' : 'Unblock';
    if (!(await askConfirm(verb + ' user ' + (user.name || user.phone) + ' (' + user.phone + ')?'))) return;
    try {
      await api('/admin/users/' + user.id + '/status', 'POST', { status });
      setError('');
      await loadUsers();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const totalPages = Math.max(1, Math.ceil(usersMeta.total / usersMeta.page_size));
  const blockedOnPage = users ? users.filter((u) => u.status === 'blocked').length : 0;

  return (
    <>
    <div className="kpis">
      <div className="kpi-card"><span className="label">Total users</span><span className="num">{usersMeta.total}</span></div>
      <div className="kpi-card"><span className="label">Page</span><span className="num">{usersMeta.page} / {totalPages}</span></div>
      <div className="kpi-card"><span className="label">Blocked on page</span><span className={'num' + (blockedOnPage > 0 ? ' warn' : '')}>{blockedOnPage}{blockedOnPage > 0 && <span className="sr-only"> (warning)</span>}</span></div>
    </div>
    <div className="search-row" style={{ marginBottom: 16 }}>
      <input
        aria-label="Search by name, phone or email"
        placeholder="Search by name, phone or email"
        value={userInput}
        onChange={(e) => setUserInput(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') applyUserSearch(); }}
      />
      <button className="btn small" onClick={applyUserSearch}>Search</button>
    </div>
    {usersLoading && <p className="muted" role="status">Loading…</p>}
    {!usersLoading && users && users.length === 0 && (
      <p className="muted">No users found{userQuery ? ' matching “' + userQuery + '”' : ''}.</p>
    )}
    {!usersLoading && users && users.length > 0 && (
    <div className="tablewrap">
    <table>
      <thead>
        <tr>
          <th>Name</th>
          <th>Phone</th>
          <th>Email</th>
          <th>Status</th>
          <th>Tenants</th>
          <th>Created</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>
        {users.map((u) => {
          const isSelf = selfUserId !== null && u.id === selfUserId;
          return (
          <tr key={u.id}>
            <td><Bdi>{u.name}</Bdi>{isSelf && <span className="small muted" style={{ marginLeft: 6 }}>(you)</span>}</td>
            <td><Bdi>{u.phone}</Bdi></td>
            <td className="small"><Bdi>{u.email}</Bdi></td>
            <td>
              <span className={'badge ' + (u.status === 'active' ? 'ok' : 'warn')}>{u.status}</span>
            </td>
            <td>
              {u.tenants.length === 0 && <span className="small">—</span>}
              {u.tenants.map((t) => (
                <span className="badge info" key={t.tenantId} style={{ marginRight: 4 }}><Bdi>{t.tenantName}</Bdi> · {t.role}</span>
              ))}
            </td>
            <td className="small">{formatPktDateTime(u.createdAt)}</td>
            <td>
              <button
                className={'btn small' + (u.status === 'blocked' ? '' : ' warn')}
                disabled={isSelf}
                title={isSelf ? 'You cannot block your own account.' : undefined}
                onClick={() => void setUserStatus(u, u.status === 'blocked' ? 'active' : 'blocked')}
              >
                {u.status === 'blocked' ? 'Unblock' : 'Block'}
              </button>
            </td>
          </tr>
          );
        })}
      </tbody>
    </table>
    </div>
    )}
    <div className="row2" style={{ marginBottom: 28 }}>
      <button className="btn small ghost" disabled={usersMeta.page <= 1} onClick={() => setUserPage(usersMeta.page - 1)}>
        ← Prev
      </button>
      <span className="small">
        Page {usersMeta.page} of {totalPages} · {usersMeta.total} user{usersMeta.total === 1 ? '' : 's'}
      </span>
      <button className="btn small ghost" disabled={usersMeta.page >= totalPages} onClick={() => setUserPage(usersMeta.page + 1)}>
        Next →
      </button>
    </div>
    </>
  );
}
