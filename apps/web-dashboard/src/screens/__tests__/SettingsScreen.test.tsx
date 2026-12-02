// dash-15: SettingsScreen — staff/API-key/webhook panels against a mocked API.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import SettingsScreen from '../SettingsScreen';

vi.mock('../../lib/api', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../lib/api')>();
  return { ...orig, api: vi.fn() };
});

import { api } from '../../lib/api';
const apiMock = vi.mocked(api);

function makeJwt(payload: Record<string, unknown>, expOffsetMs: number): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  const body = btoa(JSON.stringify({ ...payload, exp: Math.floor((Date.now() + expOffsetMs) / 1000) }))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return header + '.' + body + '.sig';
}

function routeMock(routes: Record<string, unknown>): void {
  apiMock.mockImplementation(async (path: string) => {
    const key = Object.keys(routes).find((k) => path.startsWith(k));
    if (!key) return undefined as never;
    const value = routes[key];
    if (value instanceof Error) throw value;
    return value as never;
  });
}

const err = (code: string, message: string) => Object.assign(new Error(message), { code });

const STAFF_ROWS = [
  { userId: 'owner-1', phone: '03001112222', name: 'Ayesha', role: 'owner', inviteStatus: 'active' },
  { userId: 'u-2', phone: '03003334444', name: 'Bilal', role: 'staff', inviteStatus: 'active' }
];

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(
    'cm-dashboard-token',
    makeJwt({ tenant_id: 't-1', sub: 'owner-1', role: 'owner' }, 60_000)
  );
  apiMock.mockReset();
});

afterEach(() => {
  cleanup();
});

function renderSettings(canMutate = true): void {
  render(
    <I18nProvider>
      <SettingsScreen canMutate={canMutate} />
    </I18nProvider>
  );
}

describe('SettingsScreen (dash-15)', () => {
  it('renders the staff list from GET /staff', async () => {
    routeMock({ '/staff': STAFF_ROWS });
    renderSettings();
    expect(await screen.findByText('Ayesha')).toBeTruthy();
    expect(apiMock).toHaveBeenCalledWith('/staff');
  });

  it('invites a staff member via POST /staff/invite and refreshes the list', async () => {
    routeMock({ '/staff': STAFF_ROWS });
    renderSettings();
    await screen.findByText('Ayesha');
    fireEvent.change(screen.getByPlaceholderText('Phone (03xxxxxxxxx)'), {
      target: { value: '03005556666' }
    });
    apiMock.mockResolvedValueOnce({ userId: 'u-3', phone: '03005556666', role: 'staff' });
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/staff/invite', 'POST', {
        phone: '03005556666',
        role: 'staff',
        name: undefined
      })
    );
    await waitFor(() =>
      expect(apiMock.mock.calls.filter((c) => c[0] === '/staff').length).toBeGreaterThanOrEqual(2)
    );
  });

  it('changes a role via PATCH /staff/:userId', async () => {
    routeMock({ '/staff': STAFF_ROWS });
    renderSettings();
    const select = await screen.findByLabelText('Change role for Bilal');
    fireEvent.change(select, { target: { value: 'manager' } });
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/staff/u-2', 'PATCH', { role: 'manager' }));
  });

  it('removes a member only after confirming', async () => {
    routeMock({ '/staff': STAFF_ROWS });
    renderSettings();
    const deleteButtons = await screen.findAllByRole('button', { name: 'Delete' });
    fireEvent.click(deleteButtons.find((b) => !(b as HTMLButtonElement).disabled)!);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/staff/u-2', 'DELETE'));
  });

  it('disables Delete for the signed-in user row', async () => {
    routeMock({ '/staff': STAFF_ROWS });
    renderSettings();
    await screen.findByText('Ayesha');
    const buttons = screen.getAllByRole('button', { name: 'Delete' }) as HTMLButtonElement[];
    expect(buttons.filter((b) => !b.disabled).length).toBe(1); // only Bilal's row
  });

  it('SYS3-DSH-004: disables the role select for the signed-in user row (no self-demotion)', async () => {
    routeMock({ '/staff': STAFF_ROWS });
    renderSettings();
    await screen.findByText('Ayesha');
    const ownSelect = screen.getByLabelText('Change role for Ayesha') as HTMLSelectElement;
    expect(ownSelect.disabled).toBe(true);
    const otherSelect = screen.getByLabelText('Change role for Bilal') as HTMLSelectElement;
    expect(otherSelect.disabled).toBe(false);
  });

  it('hides mutation controls in read-only support sessions but still lists data', async () => {
    routeMock({ '/staff': STAFF_ROWS });
    renderSettings(false);
    expect(await screen.findByText('Ayesha')).toBeTruthy();
    expect(screen.queryByText('Invite staff')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.getByRole('status')).toBeTruthy(); // read-only banner
  });

  it('surfaces OWNER_REQUIRED errors inline', async () => {
    routeMock({ '/staff': err('OWNER_REQUIRED', 'Owner role required for this operation') });
    renderSettings();
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('creates an API key and shows the plain key once', async () => {
    let createResponse: unknown = undefined;
    apiMock.mockImplementation(async (path: string, method?: string) => {
      // Only the POST returns the created key; the post-create list refetch
      // must get an array again.
      if (path === '/api-keys' && method === 'POST' && createResponse !== undefined) return createResponse as never;
      if (path.startsWith('/api-keys') || path.startsWith('/staff')) return [] as never;
      return undefined as never;
    });
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'API keys' }));
    // Await the panel's initial load — the Create button stays disabled
    // while busy and a sync click would be swallowed.
    await screen.findByText('No API keys yet.');
    fireEvent.change(screen.getByPlaceholderText('Key name (e.g. POS integration)'), {
      target: { value: 'POS' }
    });
    createResponse = {
      id: 'k-1', name: 'POS', active: true, scopes: ['products:read'],
      createdAt: new Date().toISOString(), api_key: 'cm_abc123'
    };
    fireEvent.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByText('cm_abc123')).toBeTruthy();
    expect(screen.getByText('Copy this key now — it is shown only once.')).toBeTruthy();
  });

  it('registers a webhook and shows the signing secret once', async () => {
    let registerResponse: unknown = undefined;
    apiMock.mockImplementation(async (path: string, method?: string) => {
      // Only the POST returns the registered endpoint; the post-register
      // list refetch must get an array again.
      if (path === '/webhooks' && method === 'POST' && registerResponse !== undefined) return registerResponse as never;
      if (path.startsWith('/webhooks') || path.startsWith('/staff')) return [] as never;
      return undefined as never;
    });
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Webhooks' }));
    // Await the panel's initial load (busy gate, see the API-key test).
    await screen.findByText('No webhook endpoints yet.');
    fireEvent.change(screen.getByPlaceholderText('https://example.com/hooks/cm'), {
      target: { value: 'https://hooks.example.com/cm' }
    });
    registerResponse = {
      id: 'w-1', url: 'https://hooks.example.com/cm', active: true,
      createdAt: new Date().toISOString(), secret: 's3cret'
    };
    fireEvent.click(screen.getByRole('button', { name: 'Register' }));
    expect(await screen.findByText('s3cret')).toBeTruthy();
  });

  it('surfaces WEBHOOK_URL_BLOCKED errors inline on register', async () => {
    let shouldReject = false;
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/webhooks' && shouldReject) {
        throw err('WEBHOOK_URL_BLOCKED', 'Webhook URL targets a private or reserved address');
      }
      if (path.startsWith('/webhooks') || path.startsWith('/staff')) return [] as never;
      return undefined as never;
    });
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'Webhooks' }));
    await screen.findByText('No webhook endpoints yet.');
    fireEvent.change(screen.getByPlaceholderText('https://example.com/hooks/cm'), {
      target: { value: 'https://127.0.0.1/x' }
    });
    shouldReject = true;
    fireEvent.click(screen.getByRole('button', { name: 'Register' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('AUD-C1-045: API-key timestamps render in fixed PKT (not the browser timezone)', async () => {
    routeMock({
      '/staff': [],
      // 20:00 UTC is 01:00 the NEXT day in PKT — the date must not drift.
      '/api-keys': [
        {
          id: 'k-1',
          name: 'CI key',
          scopes: ['orders'],
          active: true,
          lastUsedAt: '2026-11-30T20:00:00.000Z',
          createdAt: '2026-11-30T20:00:00.000Z'
        }
      ]
    });
    renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: 'API keys' }));
    expect(await screen.findAllByText('01 Dec 2026, 01:00 am PKT')).toHaveLength(2);
  });
});
