<?php

namespace App\Actions\Tenancy;

use App\Models\Branch;
use App\Models\LegalEntity;
use App\Models\StockLocation;
use App\Models\Tenant;
use App\Models\TenantMembership;
use App\Models\TenantOnboardingIdempotency;
use App\Models\TenantOnboardingReview;
use App\Models\TenantOnboardingSubmission;
use App\Models\User;
use App\Support\Tenancy\TenantContext;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

/** Resubmits a previously change-requested tenant profile as a new immutable submission. */
final class ResubmitTenantApplication
{
    public function __construct(private readonly TenantContext $tenantContext) {}

    public function execute(string $tenantId, array $data, User $owner): array
    {
        if (! $owner->hasVerifiedEmail()) {
            throw ValidationException::withMessages(['email' => ['A verified email address is required.']]);
        }

        return DB::transaction(function () use ($tenantId, $data, $owner): array {
            DB::selectOne("select set_config('app.user_id', '', true)");
            DB::selectOne("select set_config('app.tenant_id', '', true)");
            DB::selectOne("select set_config('app.active_country', '', true)");
            DB::selectOne("select set_config('app.platform_review', '', true)");
            DB::selectOne("select set_config('app.user_id', ?, true)", [(string) $owner->getAuthIdentifier()]);
            $membership = TenantMembership::query()
                ->where('tenant_id', $tenantId)
                ->where('user_id', $owner->getAuthIdentifier())
                ->where('role_key', 'owner')
                ->where('status', 'active')
                ->first();
            abort_unless($membership, 403, 'Only the active tenant owner can resubmit onboarding.');

            DB::selectOne("select set_config('app.tenant_id', ?, true)", [$tenantId]);
            // Plain read first: members can read any status of their tenant
            // (tenants_member_read). The FOR UPDATE lock is taken only on the
            // mutation path below, where PostgreSQL applies UPDATE policies —
            // tenants_owner_resubmit matches only status='restricted', so a
            // pending_review tenant (idempotent replay) or a draft tenant
            // would otherwise be invisible to the locked read and surface as
            // a wrong 404.
            $tenant = Tenant::query()->whereKey($tenantId)->firstOrFail();
            $activeCountry = strtoupper((string) config('clothhub.active_country', 'PK'));
            abort_unless(strtoupper((string) $tenant->country_code) === $activeCountry, 409, 'Tenant belongs to a different country data plane.');
            $this->tenantContext->set($tenant);
            try {
                $requestData = $data;
                unset($requestData['idempotency_key']);
                $requestHash = hash('sha256', json_encode($requestData, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR));
                $lockKey = (string) $owner->getAuthIdentifier().'|'.$tenantId.'|'.$data['idempotency_key'];
                DB::selectOne('select pg_advisory_xact_lock(hashtextextended(?, 0))', [$lockKey]);

                // Check idempotency before lifecycle state: the first successful resubmit
                // moves the tenant to pending_review, but an identical retry must still replay.
                $existing = TenantOnboardingIdempotency::query()
                    ->where('user_id', $owner->getAuthIdentifier())
                    ->where('idempotency_key', $data['idempotency_key'])
                    ->first();
                if ($existing !== null) {
                    if (! hash_equals($existing->request_hash, $requestHash)) {
                        throw ValidationException::withMessages(['idempotency_key' => ['This key has already been used with different resubmission details.']]);
                    }
                    $submission = TenantOnboardingSubmission::query()->findOrFail($existing->submission_id);
                    $legalEntity = LegalEntity::query()->where('is_primary', true)->firstOrFail();
                    $branch = Branch::query()->where('is_default', true)->firstOrFail();
                    DB::selectOne("select set_config('app.user_id', '', true)");
                    DB::selectOne("select set_config('app.tenant_id', '', true)");
                    DB::selectOne("select set_config('app.active_country', '', true)");
                    DB::selectOne("select set_config('app.platform_review', '', true)");
                    return ['tenant' => $tenant, 'submission' => $submission, 'legal_entity' => $legalEntity, 'branch' => $branch, 'idempotent_replay' => true];
                }

                // Mutation path: take the row lock now that the idempotency
                // replay case is excluded. PostgreSQL applies UPDATE policies
                // to FOR UPDATE reads, and tenants_owner_resubmit matches only
                // status='restricted' — so a tenant in any other state is
                // invisible to the locked read. Map that to the documented
                // validation response instead of a misleading 404.
                $tenant = Tenant::query()->whereKey($tenantId)->lockForUpdate()->first();
                if ($tenant === null) {
                    throw ValidationException::withMessages(['tenant' => ['Only a change-requested application may be resubmitted.']]);
                }
                if ($tenant->status !== 'restricted') {
                    throw ValidationException::withMessages(['tenant' => ['Only a change-requested application may be resubmitted.']]);
                }
                if (strtoupper((string) $data['country_code']) !== $tenant->country_code
                    || strtolower((string) $data['tenant_slug']) !== $tenant->tenant_slug) {
                    throw ValidationException::withMessages(['tenant_slug' => ['Tenant country and shop address cannot be changed during resubmission.']]);
                }

                $latestReview = TenantOnboardingReview::query()
                    ->where('tenant_id', $tenantId)
                    ->orderByDesc('reviewed_at')
                    ->orderByDesc('id')
                    ->first();
                if ($latestReview?->decision !== 'request_changes') {
                    throw ValidationException::withMessages(['tenant' => ['This application was not returned for changes and cannot be resubmitted.']]);
                }

                $previous = TenantOnboardingSubmission::query()->orderByDesc('submission_no')->firstOrFail();
                if ($previous->status !== 'changes_requested') {
                    throw ValidationException::withMessages(['tenant' => ['The latest submission is not awaiting changes.']]);
                }

                $tenant->display_name = trim($data['display_name']);
                $tenant->status = 'pending_review';
                $tenant->submitted_at = now();
                $tenant->terms_accepted_at = now();
                $tenant->terms_version = (string) config('clothhub.terms_version');
                // Verification/audit fields remain platform-controlled. A prior change request
                // has no verified_at/verified_by; its restriction_reason remains visible in history.
                $tenant->save();

                $legalEntity = LegalEntity::query()->where('is_primary', true)->firstOrFail();
                $legalEntity->legal_name = trim($data['legal_name']);
                $legalEntity->business_type = $data['business_type'];
                $legalEntity->registration_number = $data['registration_number'] ?? null;
                $legalEntity->tax_identifier = $data['tax_identifier'] ?? null;
                $legalEntity->base_currency = strtoupper($data['primary_currency']);
                $legalEntity->registered_address = $data['registered_address'];
                $legalEntity->status = 'pending_review';
                $legalEntity->save();

                $branch = Branch::query()->where('is_default', true)->firstOrFail();
                $branch->branch_code = strtoupper($data['initial_branch']['code']);
                $branch->name = trim($data['initial_branch']['name']);
                $branch->timezone = $data['timezone'];
                $branch->save();

                $stockLocation = StockLocation::query()->where('branch_id', $branch->getKey())->where('location_code', 'MAIN')->first();
                $submissionNo = (int) $previous->submission_no + 1;
                $snapshot = [
                    'tenant' => [
                        'country_code' => $tenant->country_code,
                        'tenant_slug' => $tenant->tenant_slug,
                        'display_name' => $tenant->display_name,
                        'terms_version' => $tenant->terms_version,
                    ],
                    'legal_entity' => [
                        'legal_name' => $legalEntity->legal_name,
                        'business_type' => $legalEntity->business_type,
                        'registration_number' => $legalEntity->registration_number,
                        'tax_identifier' => $legalEntity->tax_identifier,
                        'base_currency' => $legalEntity->base_currency,
                        'registered_address' => $legalEntity->registered_address,
                    ],
                    'contact' => ['phone_e164' => $data['phone_e164']],
                    'initial_branch' => [
                        'id' => $branch->getKey(), 'branch_code' => $branch->branch_code,
                        'name' => $branch->name, 'timezone' => $branch->timezone,
                        'default_stock_location_id' => $stockLocation?->getKey(),
                    ],
                ];

                $submission = TenantOnboardingSubmission::query()->create([
                    'submission_no' => $submissionNo,
                    'submitted_by' => $owner->getAuthIdentifier(),
                    'profile_snapshot' => $snapshot,
                    'status' => 'pending_review',
                    'submitted_at' => now(),
                ]);
                TenantOnboardingIdempotency::query()->create([
                    'user_id' => $owner->getAuthIdentifier(),
                    'idempotency_key' => $data['idempotency_key'],
                    'request_hash' => $requestHash,
                    'submission_id' => $submission->getKey(),
                ]);

                $result = ['tenant' => $tenant->fresh(), 'submission' => $submission, 'legal_entity' => $legalEntity, 'branch' => $branch, 'idempotent_replay' => false];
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
