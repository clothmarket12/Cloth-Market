<?php

namespace App\Actions\Tenancy;

use App\Models\PlatformMembership;
use App\Models\LegalEntity;
use App\Models\Tenant;
use App\Models\TenantOnboardingReview;
use App\Models\TenantOnboardingSubmission;
use App\Models\User;
use App\Support\Tenancy\TenantContext;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

final class ReviewTenantApplication
{
    public function __construct(private readonly TenantContext $tenantContext) {}

    public function execute(string $tenantId, User $reviewer, string $decision, ?string $notes): Tenant
    {
        abort_unless($reviewer->hasVerifiedEmail(), 403, 'Verified platform identity is required for tenant review.');

        return DB::transaction(function () use ($tenantId, $reviewer, $decision, $notes): Tenant {
            DB::selectOne("select set_config('app.user_id', '', true)");
            DB::selectOne("select set_config('app.tenant_id', '', true)");
            DB::selectOne("select set_config('app.active_country', '', true)");
            DB::selectOne("select set_config('app.platform_review', '', true)");
            DB::selectOne("select set_config('app.user_id', ?, true)", [(string) $reviewer->getAuthIdentifier()]);
            $platformMembership = PlatformMembership::query()
                ->where('user_id', $reviewer->getAuthIdentifier())
                ->where('status', 'active')
                ->whereIn('role_key', ['platform_super_admin', 'platform_tenant_verifier'])
                ->where(fn ($query) => $query->whereNull('effective_from')->orWhere('effective_from', '<=', now()))
                ->where(fn ($query) => $query->whereNull('effective_to')->orWhere('effective_to', '>', now()))
                ->first();
            abort_unless($platformMembership, 403, 'Platform tenant-review permission is required.');

            DB::selectOne("select set_config('app.tenant_id', ?, true)", [$tenantId]);
            // PostgreSQL governs SELECT ... FOR UPDATE with the table's
            // UPDATE policies, so the platform-review flag must be set
            // BEFORE the locked tenant read: tenants_platform_update is the
            // only policy a platform reviewer can pass on a locked row.
            // The flag is only set after the platform membership check above
            // and is transaction-local, so a later abort still clears it.
            DB::selectOne("select set_config('app.platform_review', '1', true)");
            $tenant = Tenant::query()->whereKey($tenantId)->lockForUpdate()->firstOrFail();
            $activeCountry = strtoupper((string) config('clothhub.active_country', 'PK'));
            abort_unless(strtoupper((string) $tenant->country_code) === $activeCountry, 409, 'Tenant belongs to a different country data plane.');
            $this->tenantContext->set($tenant);
            try {
                if ($tenant->status !== 'pending_review') {
                    throw ValidationException::withMessages(['tenant' => ['Only pending-review tenants can be reviewed.']]);
                }

                $submission = TenantOnboardingSubmission::query()
                    ->where('status', 'pending_review')
                    ->orderByDesc('submission_no')
                    ->lockForUpdate()
                    ->firstOrFail();

                $tenant->status = $decision === 'approve' ? 'active' : 'restricted';
                $tenant->verified_at = $decision === 'approve' ? now() : null;
                $tenant->verified_by = $decision === 'approve' ? $reviewer->getAuthIdentifier() : null;
                $tenant->restriction_reason = $decision === 'approve' ? null : trim((string) $notes);
                $tenant->save();

                $legalEntity = LegalEntity::query()->where('is_primary', true)->firstOrFail();
                $legalEntity->status = $decision === 'approve' ? 'active' : 'restricted';
                $legalEntity->save();

                $submission->status = match ($decision) {
                    'approve' => 'approved',
                    'request_changes' => 'changes_requested',
                    'reject' => 'rejected',
                };
                $submission->save();

                $review = new TenantOnboardingReview([
                    'submission_id' => $submission->getKey(),
                    'reviewed_by' => $reviewer->getAuthIdentifier(),
                    'decision' => $decision,
                    'notes' => $notes,
                    'reviewed_at' => now(),
                ]);
                $review->save();

                $result = $tenant->fresh();
                DB::selectOne("select set_config('app.user_id', '', true)");
                DB::selectOne("select set_config('app.tenant_id', '', true)");
                DB::selectOne("select set_config('app.active_country', '', true)");
                DB::selectOne("select set_config('app.platform_review', '', true)");
                return $result;
            } finally {
                $this->tenantContext->clear();
            }
        }, attempts: 3);
    }
}
