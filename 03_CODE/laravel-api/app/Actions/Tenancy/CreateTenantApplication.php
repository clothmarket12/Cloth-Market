<?php

namespace App\Actions\Tenancy;

use App\Models\Branch;
use App\Models\LegalEntity;
use App\Models\StockLocation;
use App\Models\Tenant;
use App\Models\TenantMembership;
use App\Models\TenantOnboardingSubmission;
use App\Models\User;
use App\Support\Tenancy\TenantContext;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use LogicException;

/**
 * Provisions a pending tenant, owner membership, legal entity, initial branch and stock location
 * atomically. Tenant status remains pending_review until a separately authorized platform reviewer
 * approves it. No product, stock, order or payment write is enabled by creating an application.
 */
final class CreateTenantApplication
{
    public function __construct(private readonly TenantContext $tenantContext) {}

    public function execute(array $data, User $owner): array
    {
        if (! $owner->hasVerifiedEmail()) {
            throw new LogicException('A verified identity is required to create a tenant.');
        }

        return DB::transaction(function () use ($data, $owner): array {
            DB::selectOne("select set_config('app.user_id', '', true)");
            DB::selectOne("select set_config('app.tenant_id', '', true)");
            DB::selectOne("select set_config('app.active_country', '', true)");
            DB::selectOne("select set_config('app.platform_review', '', true)");
            DB::selectOne("select set_config('app.user_id', ?, true)", [(string) $owner->getAuthIdentifier()]);
            DB::selectOne("select set_config('app.active_country', ?, true)", [strtoupper((string) config('clothhub.active_country', 'PK'))]);

            $requestData = $data;
            unset($requestData['idempotency_key']);
            $requestHash = hash('sha256', json_encode($requestData, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR));
            $lockKey = (string) $owner->getAuthIdentifier().'|'.$data['idempotency_key'];
            DB::selectOne('select pg_advisory_xact_lock(hashtextextended(?, 0))', [$lockKey]);
            $existingRequest = DB::table('tenant_creation_idempotency')
                ->where('user_id', $owner->getAuthIdentifier())
                ->where('idempotency_key', $data['idempotency_key'])
                ->first();
            if ($existingRequest !== null) {
                if (! hash_equals($existingRequest->request_hash, $requestHash)) {
                    throw ValidationException::withMessages(['idempotency_key' => ['This key has already been used with different tenant details.']]);
                }
                $existingTenant = Tenant::query()->findOrFail($existingRequest->tenant_id);
                DB::selectOne("select set_config('app.tenant_id', ?, true)", [(string) $existingTenant->getKey()]);
                $this->tenantContext->set($existingTenant);
                try {
                    $existingMembership = TenantMembership::query()
                        ->where('tenant_id', $existingTenant->getKey())
                        ->where('user_id', $owner->getAuthIdentifier())
                        ->firstOrFail();
                    $existingLegalEntity = LegalEntity::query()->where('is_primary', true)->firstOrFail();
                    $existingBranch = Branch::query()->where('is_default', true)->firstOrFail();
                    $existingLocation = StockLocation::query()->where('branch_id', $existingBranch->getKey())->where('location_code', 'MAIN')->firstOrFail();
                    $existingSubmission = TenantOnboardingSubmission::query()->orderByDesc('submission_no')->firstOrFail();

                    $result = [
                        'tenant' => $existingTenant,
                        'membership' => $existingMembership,
                        'legal_entity' => $existingLegalEntity,
                        'branch' => $existingBranch,
                        'stock_location' => $existingLocation,
                        'submission' => $existingSubmission,
                        'idempotent_replay' => true,
                    ];
                    $this->clearDatabaseContext();
                    return $result;
                } finally {
                    $this->tenantContext->clear();
                }
            }

            $country = strtoupper((string) $data['country_code']);
            $tenant = Tenant::query()->create([
                'country_code' => $country,
                'tenant_slug' => strtolower($data['tenant_slug']),
                'display_name' => trim($data['display_name']),
                'status' => 'pending_review',
                'owner_user_id' => $owner->getAuthIdentifier(),
                'terms_accepted_at' => now(),
                'terms_version' => (string) config('clothhub.terms_version'),
                'submitted_at' => now(),
            ]);

            DB::selectOne("select set_config('app.tenant_id', ?, true)", [(string) $tenant->getKey()]);
            $this->tenantContext->set($tenant);

            try {
                $membership = TenantMembership::query()->create([
                    'tenant_id' => $tenant->getKey(),
                    'user_id' => $owner->getAuthIdentifier(),
                    'status' => 'active',
                    'role_key' => 'owner',
                    'joined_at' => now(),
                ]);

                $legalEntity = LegalEntity::query()->create([
                    'entity_code' => 'PRIMARY',
                    'legal_name' => trim($data['legal_name']),
                    'business_type' => $data['business_type'],
                    'country_code' => $country,
                    'base_currency' => strtoupper($data['primary_currency']),
                    'registration_number' => $data['registration_number'] ?? null,
                    'tax_identifier' => $data['tax_identifier'] ?? null,
                    'registered_address' => $data['registered_address'],
                    'is_primary' => true,
                    'status' => 'pending_review',
                ]);

                $branch = Branch::query()->create([
                    'legal_entity_id' => $legalEntity->getKey(),
                    'branch_code' => strtoupper($data['initial_branch']['code']),
                    'name' => trim($data['initial_branch']['name']),
                    'timezone' => $data['timezone'],
                    'status' => 'active',
                    'is_default' => true,
                ]);

                $stockLocation = StockLocation::query()->create([
                    'branch_id' => $branch->getKey(),
                    'location_code' => 'MAIN',
                    'location_type' => 'retail',
                    'is_sellable' => true,
                    'status' => 'active',
                ]);

                DB::table('membership_branch_access')->insert([
                    'id' => (string) Str::uuid(),
                    'tenant_id' => $tenant->getKey(),
                    'membership_id' => $membership->getKey(),
                    'branch_id' => $branch->getKey(),
                    'access_level' => 'read_only',
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);

                $snapshot = [
                    'tenant' => [
                        'country_code' => $country,
                        'tenant_slug' => strtolower($data['tenant_slug']),
                        'display_name' => trim($data['display_name']),
                        'terms_version' => (string) config('clothhub.terms_version'),
                    ],
                    'legal_entity' => [
                        'legal_name' => trim($data['legal_name']),
                        'business_type' => $data['business_type'],
                        'registration_number' => $data['registration_number'] ?? null,
                        'tax_identifier' => $data['tax_identifier'] ?? null,
                        'base_currency' => strtoupper($data['primary_currency']),
                        'registered_address' => $data['registered_address'],
                    ],
                    'contact' => ['phone_e164' => $data['phone_e164']],
                    'initial_branch' => [
                        'id' => $branch->getKey(),
                        'branch_code' => $branch->branch_code,
                        'name' => $branch->name,
                        'timezone' => $branch->timezone,
                        'default_stock_location_id' => $stockLocation->getKey(),
                    ],
                ];

                $submission = TenantOnboardingSubmission::query()->create([
                    'submission_no' => 1,
                    'submitted_by' => $owner->getAuthIdentifier(),
                    'profile_snapshot' => $snapshot,
                    'status' => 'pending_review',
                    'submitted_at' => now(),
                ]);

                DB::table('tenant_creation_idempotency')->insert([
                    'id' => (string) Str::uuid(),
                    'user_id' => $owner->getAuthIdentifier(),
                    'idempotency_key' => $data['idempotency_key'],
                    'request_hash' => $requestHash,
                    'tenant_id' => $tenant->getKey(),
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);

                $result = [
                    'tenant' => $tenant->fresh(),
                    'idempotent_replay' => false,
                    'membership' => $membership,
                    'legal_entity' => $legalEntity,
                    'branch' => $branch,
                    'stock_location' => $stockLocation,
                    'submission' => $submission,
                ];
                $this->clearDatabaseContext();
                return $result;
            } finally {
                $this->tenantContext->clear();
            }
        }, attempts: 3);
    }

    private function clearDatabaseContext(): void
    {
        DB::selectOne("select set_config('app.user_id', '', true)");
        DB::selectOne("select set_config('app.tenant_id', '', true)");
        DB::selectOne("select set_config('app.active_country', '', true)");
        DB::selectOne("select set_config('app.platform_review', '', true)");
    }
}
