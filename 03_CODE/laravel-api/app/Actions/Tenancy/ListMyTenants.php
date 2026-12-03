<?php

namespace App\Actions\Tenancy;

use App\Models\TenantMembership;
use App\Models\User;
use Illuminate\Support\Facades\DB;

final class ListMyTenants
{
    public function execute(User $user): array
    {
        return DB::transaction(function () use ($user): array {
            DB::selectOne("select set_config('app.user_id', '', true)");
            DB::selectOne("select set_config('app.tenant_id', '', true)");
            DB::selectOne("select set_config('app.active_country', '', true)");
            DB::selectOne("select set_config('app.platform_review', '', true)");
            DB::selectOne("select set_config('app.user_id', ?, true)", [(string) $user->getAuthIdentifier()]);

            $activeCountry = strtoupper((string) config('clothhub.active_country', 'PK'));
            $result = TenantMembership::query()
                ->where('user_id', $user->getAuthIdentifier())
                ->whereHas('tenant', fn ($query) => $query->where('country_code', $activeCountry))
                ->with(['tenant' => fn ($query) => $query->where('country_code', $activeCountry)->select('id','country_code','tenant_slug','display_name','status')])
                ->orderBy('created_at')
                ->get()
                ->map(fn (TenantMembership $membership): array => [
                    'membership_id' => $membership->getKey(),
                    'role' => $membership->role_key,
                    'membership_status' => $membership->status,
                    'tenant' => $membership->tenant ? [
                        'id' => $membership->tenant->getKey(),
                        'country_code' => $membership->tenant->country_code,
                        'slug' => $membership->tenant->tenant_slug,
                        'name' => $membership->tenant->display_name,
                        'status' => $membership->tenant->status,
                        'can_enter' => $membership->tenant->status === 'active' && $membership->status === 'active',
                    ] : null,
                ])->all();

            DB::selectOne("select set_config('app.user_id', '', true)");
            return $result;
        });
    }
}
