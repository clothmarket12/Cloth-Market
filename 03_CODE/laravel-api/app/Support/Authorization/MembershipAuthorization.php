<?php

namespace App\Support\Authorization;

use App\Models\TenantMembership;
use App\Models\User;
use App\Support\Tenancy\TenantContext;
use Illuminate\Support\Arr;
use Illuminate\Support\Facades\DB;

/** Fail-closed permission checks for the starter RBAC catalogue. */
final class MembershipAuthorization
{
    public function __construct(private readonly TenantContext $tenantContext) {}

    public function allows(User $user, string $permission, ?string $branchId = null): bool
    {
        $tenantId = $this->tenantContext->id();
        if ($tenantId === null) {
            return false;
        }

        $membership = TenantMembership::query()
            ->where('tenant_id', $tenantId)
            ->where('user_id', $user->getAuthIdentifier())
            ->where('status', 'active')
            ->first();

        if ($membership === null) {
            return false;
        }

        $role = config('clothhub_permissions.roles.'.$membership->role_key);
        // Permission identifiers contain literal dots (e.g.
        // "catalogue.products.read"); config() would walk them as nested
        // segments, so read the array and match the literal key with Arr::get.
        $permissionDefinition = Arr::get(config('clothhub_permissions.permissions'), $permission);
        if (! is_array($role) || ! is_array($permissionDefinition)) {
            return false;
        }

        $grants = $role['permissions'] ?? [];
        if (! in_array('*', $grants, true) && ! in_array($permission, $grants, true)) {
            return false;
        }

        if (($permissionDefinition['scope'] ?? null) === 'tenant' || ($role['scope'] ?? null) === 'tenant') {
            return true;
        }

        // Branch-scoped permissions always fail closed when a branch is not supplied.
        if ($branchId === null) {
            return false;
        }

        $branchAccess = DB::table('membership_branch_access')
            ->where('tenant_id', $tenantId)
            ->where('membership_id', $membership->id)
            ->where('branch_id', $branchId)
            ->value('access_level');

        // Unknown values fail closed. A read-only branch assignment must never authorize a write.
        $requiredAccess = $permissionDefinition['access'] ?? 'write';
        return match ($branchAccess) {
            'read_only' => $requiredAccess === 'read',
            'operational' => in_array($requiredAccess, ['read', 'write'], true),
            'manager' => in_array($requiredAccess, ['read', 'write', 'manager'], true),
            default => false,
        };
    }
}
