// cs-05: ReturnsScreen renders timestamps in PKT via the shared formatter.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../lib/i18n';
import ReturnsScreen from '../ReturnsScreen';

vi.mock('../../lib/api', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../lib/api')>();
  return { ...orig, api: vi.fn(), getActiveTenantId: () => 't-1' };
});

import { api } from '../../lib/api';
const apiMock = vi.mocked(api);

// AUD-C1-037: approve/reject gating reads the session role, so every render
// needs a real owner JWT (scoped for the read-only support-session case).
function setRoleToken(scoped = false): void {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const body = btoa(
    JSON.stringify({ tenant_id: 't-1', role: 'owner', exp: Math.floor(Date.now() / 1000) + 3600, ...(scoped ? { scoped: true } : {}) })
  ).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  localStorage.setItem('cm-dashboard-token', header + '.' + body + '.sig');
}

beforeEach(() => {
  localStorage.clear();
  setRoleToken();
  apiMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('ReturnsScreen (cs-05)', () => {
  it('renders created_at in PKT', async () => {
    apiMock.mockResolvedValue({
      data: [
        {
          id: 'r-1',
          order_number: 'ORD-1',
          customer_phone: '03001234567',
          reason: 'Damaged',
          status: 'pending',
          created_at: '2026-11-15T10:00:00Z'
        }
      ]
    } as never);
    render(
      <I18nProvider>
        <ReturnsScreen />
      </I18nProvider>
    );
    await waitFor(() =>
      expect(screen.getByText(/15 Nov 2026, 03:00 pm PKT/)).toBeTruthy()
    );
  });

  it('AUD-C1-037: a scoped support session shows the banner and hides approve/reject', async () => {
    localStorage.clear();
    setRoleToken(true);
    apiMock.mockResolvedValue({
      data: [
        {
          id: 'r-1',
          order_number: 'ORD-1',
          customer_phone: '03001234567',
          reason: 'Damaged',
          status: 'pending',
          created_at: '2026-11-15T10:00:00Z',
          item_name: 'Kurta',
          sku: 'K-1',
          requested_qty: 1
        }
      ]
    } as never);
    render(
      <I18nProvider>
        <ReturnsScreen />
      </I18nProvider>
    );
    expect(await screen.findByText('Read-only support session — changes are disabled.')).toBeTruthy();
    // The request is still visible, but no decision buttons (no dead 403s).
    expect(screen.getByText('Kurta')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve (refund)' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });
});
