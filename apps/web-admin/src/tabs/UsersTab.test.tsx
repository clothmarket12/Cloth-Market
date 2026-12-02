// SYS4-ADM-002: the operator's own row must not offer a Block action the
// server rejects with CANNOT_BLOCK_SELF. The admin JWT's `sub` claim is decoded
// client-side and the matching row's Block button is disabled.
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import UsersTab from './UsersTab';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function makeAdminJwt(sub: string): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  const body = btoa(JSON.stringify({ sub, role: 'admin', is_platform_admin: true, exp: Math.floor(Date.now() / 1000) + 3600 }))
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return header + '.' + body + '.sig';
}

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

function user(id: string, name: string, phone: string) {
  return {
    id,
    phone,
    email: name.toLowerCase() + '@example.com',
    name,
    status: 'active' as const,
    locale: 'en',
    createdAt: '2026-01-01T00:00:00.000Z',
    tenants: []
  };
}

describe('UsersTab self-block guard (SYS4-ADM-002)', () => {
  it('disables Block on the signed-in operator row but not on other rows', async () => {
    localStorage.setItem('cm-admin-token', makeAdminJwt('u-self'));
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/users')) {
        return jsonResponse(200, {
          data: [user('u-self', 'Me', '03001111111'), user('u-other', 'Other', '03002222222')],
          meta: { page: 1, page_size: 20, total: 2 }
        });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    render(<UsersTab setError={vi.fn()} askConfirm={vi.fn(async () => true)} registerReload={() => () => {}} />);
    const selfRow = (await screen.findByText('Me')).closest('tr')!;
    const otherRow = screen.getByText('Other').closest('tr')!;
    expect((within(selfRow).getByRole('button', { name: 'Block' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(otherRow).getByRole('button', { name: 'Block' }) as HTMLButtonElement).disabled).toBe(false);
    // The self row is marked so the disabled state is self-explanatory.
    expect(within(selfRow).getByText('(you)')).toBeTruthy();
  });

  it('keeps Block enabled for every row when the stored token has no sub claim', async () => {
    localStorage.setItem('cm-admin-token', 'not-a-jwt');
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/users')) {
        return jsonResponse(200, {
          data: [user('u-other', 'Other', '03002222222')],
          meta: { page: 1, page_size: 20, total: 1 }
        });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    render(<UsersTab setError={vi.fn()} askConfirm={vi.fn(async () => true)} registerReload={() => () => {}} />);
    const otherRow = (await screen.findByText('Other')).closest('tr')!;
    expect((within(otherRow).getByRole('button', { name: 'Block' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
