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

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(
    'cm-dashboard-token',
    (() => {
      const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
        .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
      const body = btoa(JSON.stringify({ tenant_id: 't-1', role: 'owner', exp: Math.floor(Date.now() / 1000) + 3600 }))
        .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
      return header + '.' + body + '.sig';
    })()
  );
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
});
