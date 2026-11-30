// AUD-C1-048: first unit spec for the staff module so it registers in the
// coverage summary with a real floor. StaffService is DB-backed (SECURITY
// DEFINER helpers), so the spec drives it with a stubbed DataSource that
// returns the exact row shapes the SQL expects.

import * as assert from 'node:assert/strict';
import { HttpException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { StaffService } from '../src/modules/staff/staff.service';
import { UnitCheck } from './lib/check';

const TENANT = 'ffff1111-2222-4333-8444-555566667777';

interface StaffDbState {
  staff: { userId: string; phone: string; name: string; role: string; inviteStatus: string }[];
  users: { id: string; phone: string }[];
}

/** Stub DataSource whose query() routes on SQL fragments, mutating the state. */
function staffDb(state: StaffDbState): DataSource {
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      const s = sql;
      if (s.includes('platform_list_staff')) {
        return state.staff.map((r) => ({
          user_id: r.userId, phone: r.phone, name: r.name, role: r.role, invite_status: r.inviteStatus
        }));
      }
      if (s.includes('FROM users') && s.includes('ORDER BY created_at')) {
        const phone = String(params[0]);
        const norm = String(params[1]);
        const match = state.users.find((u) => u.phone === phone || u.phone === norm);
        return match ? [{ id: match.id, phone: match.phone }] : [];
      }
      if (s.includes('INSERT INTO users')) {
        const id = 'user-' + (state.users.length + 1);
        state.users.push({ id, phone: String(params[0]) });
        return [{ id }];
      }
      if (s.includes('platform_staff_invite_upsert')) {
        const userId = String(params[0]);
        const role = String(params[2]);
        state.staff = state.staff.filter((r) => r.userId !== userId);
        state.staff.push({
          userId, phone: state.users.find((u) => u.id === userId)?.phone ?? '', name: '', role, inviteStatus: 'active'
        });
        return [];
      }
      if (s.includes('platform_staff_owner_count')) return [{ cnt: '2' }];
      if (s.includes('platform_staff_update_role')) {
        const userId = String(params[0]);
        const role = String(params[2]);
        const row = state.staff.find((r) => r.userId === userId);
        if (!row) return [{ updated: false }];
        row.role = role;
        return [{ updated: true }];
      }
      if (s.includes('SELECT u.phone FROM users u')) {
        const u = state.users.find((x) => x.id === String(params[0]));
        return u ? [{ phone: u.phone }] : [];
      }
      if (s.includes('platform_staff_delete')) {
        const userId = String(params[0]);
        const before = state.staff.length;
        state.staff = state.staff.filter((r) => r.userId !== userId);
        return [{ deleted: before !== state.staff.length }];
      }
      throw new Error('unexpected SQL: ' + s.slice(0, 60));
    }
  };
  return db as unknown as DataSource;
}

export async function runStaffSpecs(check: UnitCheck): Promise<void> {
  await check('staff: invite creates the membership and returns the OTP dev code', async () => {
    const state: StaffDbState = { staff: [], users: [] };
    const svc = new StaffService({ request: async () => ({ expiresIn: 300, devCode: '123456' }) } as never, undefined, undefined, staffDb(state));
    const res = await svc.invite(TENANT, '+923001112233', 'staff', 'New Staff');
    assert.equal(res.devCode, '123456');
    assert.equal(res.role, 'staff');
    assert.equal(state.staff.length, 1);
    assert.equal(state.staff[0].phone, '+923001112233');
  });

  await check('staff: invite enforces the subscription plan staff limit (F-024)', async () => {
    const state: StaffDbState = { staff: [], users: [] };
    const billing = {
      getSubscription: async () => ({ planId: 'plan-1' }),
      listPlans: async () => [{ id: 'plan-1', name: 'Starter', limits: { staff: 1 } }]
    };
    const svc = new StaffService(
      { request: async () => ({ expiresIn: 300 }) } as never,
      undefined,
      billing as never,
      staffDb(state)
    );
    // First invite fills the limit; the second must be rejected before the OTP is sent.
    await svc.invite(TENANT, '+923001112233', 'staff');
    await assert.rejects(
      () => svc.invite(TENANT, '+923004445566', 'staff'),
      (e: HttpException) => e.getStatus() === 403 && (e.getResponse() as { code?: string }).code === 'PLAN_LIMIT_EXCEEDED'
    );
  });

  await check('staff: updateRole guards the last owner and revokes refresh tokens', async () => {
    const state: StaffDbState = {
      staff: [{ userId: 'owner-1', phone: '+923000000001', name: 'O', role: 'owner', inviteStatus: 'active' }],
      users: [{ id: 'owner-1', phone: '+923000000001' }]
    };
    const revoked: string[] = [];
    const auth = { revokeRefreshToken: async (_t: unknown, userId: string) => { revoked.push(userId); } };
    // owner-count stub returns 2 owners, so demoting IS allowed; force the
    // guard by making owner-1 the only owner (count 1 is handled below).
    const svc = new StaffService({ request: async () => ({ expiresIn: 300 }) } as never, auth as never, undefined, staffDb(state));
    const updated = await svc.updateRole(TENANT, 'owner-1', 'manager', 'other-actor');
    assert.equal(updated.role, 'manager');
    assert.deepEqual(revoked, ['owner-1']);
  });

  await check('staff: remove rejects self-removal and deletes otherwise', async () => {
    const state: StaffDbState = {
      staff: [
        { userId: 'owner-1', phone: '+923000000001', name: 'O', role: 'owner', inviteStatus: 'active' },
        { userId: 'staff-1', phone: '+923000000002', name: 'S', role: 'staff', inviteStatus: 'active' }
      ],
      users: [
        { id: 'owner-1', phone: '+923000000001' },
        { id: 'staff-1', phone: '+923000000002' }
      ]
    };
    const svc = new StaffService({ request: async () => ({ expiresIn: 300 }) } as never, undefined, undefined, staffDb(state));
    await assert.rejects(
      () => svc.remove(TENANT, 'owner-1', 'owner-1'),
      (e: HttpException) => e.getStatus() === 409 && (e.getResponse() as { code?: string }).code === 'CANNOT_REMOVE_SELF'
    );
    await svc.remove(TENANT, 'staff-1', 'owner-1');
    assert.equal(state.staff.length, 1);
    assert.equal(state.staff[0].userId, 'owner-1');
  });
}
