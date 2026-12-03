<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::table('tenants', function (Blueprint $table): void {
            $table->uuid('owner_user_id')->nullable()->index();
            $table->timestampTz('terms_accepted_at')->nullable();
            $table->string('terms_version', 40)->nullable();
            $table->timestampTz('submitted_at')->nullable();
            $table->timestampTz('verified_at')->nullable();
            $table->uuid('verified_by')->nullable();
            $table->text('restriction_reason')->nullable();
        });
        Schema::table('tenants', function (Blueprint $table): void {
            $table->foreign('owner_user_id')->references('id')->on('users')->restrictOnDelete();
            $table->foreign('verified_by')->references('id')->on('users')->nullOnDelete();
        });

        Schema::create('platform_memberships', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('user_id');
            $table->string('role_key', 60);
            $table->string('status', 24)->default('active');
            $table->timestampTz('effective_from')->nullable();
            $table->timestampTz('effective_to')->nullable();
            $table->timestampsTz();
            $table->foreign('user_id')->references('id')->on('users')->restrictOnDelete();
            $table->unique(['user_id', 'role_key']);
            $table->index(['user_id', 'status']);
        });

        Schema::create('tenant_creation_idempotency', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('user_id');
            $table->string('idempotency_key', 120);
            $table->char('request_hash', 64);
            $table->uuid('tenant_id');
            $table->timestampsTz();
            $table->foreign('user_id')->references('id')->on('users')->restrictOnDelete();
            $table->foreign('tenant_id')->references('id')->on('tenants')->restrictOnDelete();
            $table->unique(['user_id', 'idempotency_key'], 'uq_tenant_create_user_idem');
        });

        Schema::create('legal_entities', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->string('entity_code', 40);
            $table->string('legal_name', 180);
            $table->string('business_type', 40);
            $table->char('country_code', 2);
            $table->char('base_currency', 3);
            $table->string('registration_number', 100)->nullable();
            $table->string('tax_identifier', 100)->nullable();
            $table->jsonb('registered_address')->default('{}');
            $table->boolean('is_primary')->default(false);
            $table->string('status', 24)->default('pending_review');
            $table->timestampsTz();
            $table->foreign('tenant_id')->references('id')->on('tenants')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'entity_code']);
        });

        Schema::table('branches', function (Blueprint $table): void {
            $table->uuid('legal_entity_id')->nullable();
            $table->boolean('is_default')->default(false);
        });

        // Existing development tenants receive a provisional legal entity so this migration
        // can be applied to a non-empty disposable database without orphaning their branches.
        DB::statement(<<<'SQL'
            INSERT INTO legal_entities
              (id, tenant_id, entity_code, legal_name, business_type, country_code, base_currency,
               registered_address, is_primary, status, created_at, updated_at)
            SELECT gen_random_uuid(), t.id, 'PRIMARY', t.display_name, 'other', t.country_code,
                   CASE t.country_code WHEN 'PK' THEN 'PKR' WHEN 'IN' THEN 'INR' WHEN 'BD' THEN 'BDT' ELSE 'XXX' END,
                   '{}'::jsonb, TRUE, 'pending_review', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            FROM tenants t
            WHERE NOT EXISTS (SELECT 1 FROM legal_entities le WHERE le.tenant_id = t.id AND le.is_primary = TRUE)
        SQL);
        DB::statement(<<<'SQL'
            UPDATE branches b SET legal_entity_id = le.id
            FROM legal_entities le
            WHERE le.tenant_id = b.tenant_id AND le.is_primary = TRUE AND b.legal_entity_id IS NULL
        SQL);
        DB::statement('ALTER TABLE branches ALTER COLUMN legal_entity_id SET NOT NULL');
        DB::statement('CREATE UNIQUE INDEX uq_branches_one_default_per_tenant ON branches (tenant_id) WHERE is_default = TRUE');
        DB::statement('CREATE UNIQUE INDEX uq_legal_entities_one_primary_per_tenant ON legal_entities (tenant_id) WHERE is_primary = TRUE');
        Schema::table('branches', function (Blueprint $table): void {
            $table->foreign(['tenant_id', 'legal_entity_id'])
                ->references(['tenant_id', 'id'])->on('legal_entities')->restrictOnDelete();
            $table->index(['tenant_id', 'legal_entity_id']);
        });

        Schema::create('tenant_onboarding_submissions', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->unsignedInteger('submission_no');
            $table->uuid('submitted_by');
            $table->jsonb('profile_snapshot');
            $table->string('status', 32)->default('pending_review');
            $table->timestampTz('submitted_at');
            $table->timestampsTz();
            $table->foreign(['tenant_id'])->references(['id'])->on('tenants')->restrictOnDelete();
            $table->foreign('submitted_by')->references('id')->on('users')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->unique(['tenant_id', 'submission_no']);
            $table->index(['tenant_id', 'status', 'submitted_at']);
        });

        Schema::create('tenant_onboarding_reviews', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('submission_id');
            $table->uuid('reviewed_by');
            $table->string('decision', 32);
            $table->text('notes')->nullable();
            $table->timestampTz('reviewed_at');
            $table->timestampsTz();
            $table->foreign(['tenant_id', 'submission_id'])
                ->references(['tenant_id', 'id'])->on('tenant_onboarding_submissions')->restrictOnDelete();
            $table->foreign('reviewed_by')->references('id')->on('users')->restrictOnDelete();
            $table->unique(['tenant_id', 'id']);
            $table->index(['tenant_id', 'reviewed_at']);
        });

        DB::statement("UPDATE tenants SET status = 'draft' WHERE status = 'pending'");
        DB::statement("ALTER TABLE tenants ALTER COLUMN status SET DEFAULT 'draft'");
        DB::statement("ALTER TABLE tenants ADD CONSTRAINT chk_tenant_lifecycle_status CHECK (status IN ('draft','pending_review','active','restricted','suspended','offboarding','closed'))");
        DB::statement("ALTER TABLE platform_memberships ADD CONSTRAINT chk_platform_membership_role CHECK (role_key IN ('platform_super_admin','platform_tenant_verifier','platform_support','platform_finance','marketplace_governance'))");
        DB::statement("ALTER TABLE legal_entities ADD CONSTRAINT chk_legal_entity_currency CHECK (base_currency ~ '^[A-Z]{3}$')");
        DB::statement("ALTER TABLE tenant_creation_idempotency ADD CONSTRAINT chk_tenant_create_hash CHECK (request_hash ~ '^[0-9a-f]{64}$')");
        DB::statement("ALTER TABLE platform_memberships ADD CONSTRAINT chk_platform_membership_status CHECK (status IN ('active','suspended','revoked'))");
        DB::statement("ALTER TABLE tenant_onboarding_submissions ADD CONSTRAINT chk_tenant_submission_status CHECK (status IN ('pending_review','approved','changes_requested','rejected'))");
        DB::statement("ALTER TABLE tenant_onboarding_reviews ADD CONSTRAINT chk_tenant_review_decision CHECK (decision IN ('approve','request_changes','reject'))");
        DB::unprepared(<<<'SQL'
            CREATE OR REPLACE FUNCTION clothhub_guard_tenant_lifecycle() RETURNS trigger
            LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.country_code IS DISTINCT FROM OLD.country_code OR NEW.tenant_slug IS DISTINCT FROM OLD.tenant_slug THEN
                    RAISE EXCEPTION 'Tenant country and slug are immutable after creation' USING ERRCODE = '23514';
                END IF;
                IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
                    (OLD.status = 'draft' AND NEW.status = 'pending_review') OR
                    (OLD.status = 'pending_review' AND NEW.status IN ('active','restricted')) OR
                    (OLD.status = 'restricted' AND NEW.status IN ('pending_review','suspended','offboarding')) OR
                    (OLD.status = 'active' AND NEW.status IN ('restricted','suspended','offboarding')) OR
                    (OLD.status = 'suspended' AND NEW.status IN ('active','offboarding')) OR
                    (OLD.status = 'offboarding' AND NEW.status = 'closed')
                ) THEN
                    RAISE EXCEPTION 'Invalid tenant lifecycle transition: % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
                END IF;
                RETURN NEW;
            END; $$;
            CREATE TRIGGER trg_tenants_lifecycle_guard
              BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION clothhub_guard_tenant_lifecycle();

            CREATE OR REPLACE FUNCTION clothhub_guard_onboarding_submission() RETURNS trigger
            LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
                   OR NEW.submission_no IS DISTINCT FROM OLD.submission_no
                   OR NEW.submitted_by IS DISTINCT FROM OLD.submitted_by
                   OR NEW.profile_snapshot IS DISTINCT FROM OLD.profile_snapshot
                   OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at THEN
                    RAISE EXCEPTION 'Onboarding submission snapshot is immutable' USING ERRCODE = '23514';
                END IF;
                IF NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'pending_review' AND NEW.status IN ('approved','changes_requested','rejected')) THEN
                    RAISE EXCEPTION 'Invalid onboarding submission status transition' USING ERRCODE = '23514';
                END IF;
                RETURN NEW;
            END; $$;
            CREATE TRIGGER trg_tenant_onboarding_submission_guard
              BEFORE UPDATE ON tenant_onboarding_submissions FOR EACH ROW EXECUTE FUNCTION clothhub_guard_onboarding_submission();
            CREATE OR REPLACE FUNCTION clothhub_prevent_onboarding_review_mutation() RETURNS trigger
            LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Onboarding review records are immutable' USING ERRCODE = '23514'; END; $$;
            CREATE TRIGGER trg_tenant_onboarding_review_immutable
              BEFORE UPDATE OR DELETE ON tenant_onboarding_reviews FOR EACH ROW EXECUTE FUNCTION clothhub_prevent_onboarding_review_mutation();
            SQL);
    }

    public function down(): void
    {
        Schema::dropIfExists('tenant_onboarding_reviews');
        Schema::dropIfExists('tenant_creation_idempotency');
        Schema::dropIfExists('tenant_onboarding_submissions');
        DB::statement('DROP TRIGGER IF EXISTS trg_tenant_onboarding_review_immutable ON tenant_onboarding_reviews');
        DB::statement('DROP FUNCTION IF EXISTS clothhub_prevent_onboarding_review_mutation()');
        DB::statement('DROP TRIGGER IF EXISTS trg_tenant_onboarding_submission_guard ON tenant_onboarding_submissions');
        DB::statement('DROP FUNCTION IF EXISTS clothhub_guard_onboarding_submission()');
        DB::statement('DROP TRIGGER IF EXISTS trg_tenants_lifecycle_guard ON tenants');
        DB::statement('DROP FUNCTION IF EXISTS clothhub_guard_tenant_lifecycle()');
        DB::statement('DROP INDEX IF EXISTS uq_branches_one_default_per_tenant');
        DB::statement('DROP INDEX IF EXISTS uq_legal_entities_one_primary_per_tenant');
        Schema::table('branches', function (Blueprint $table): void {
            $table->dropForeign(['tenant_id', 'legal_entity_id']);
            $table->dropIndex(['tenant_id', 'legal_entity_id']);
            $table->dropColumn(['legal_entity_id', 'is_default']);
        });
        Schema::dropIfExists('legal_entities');
        Schema::dropIfExists('platform_memberships');
        DB::statement('ALTER TABLE tenants DROP CONSTRAINT IF EXISTS chk_tenant_lifecycle_status');
        Schema::table('tenants', function (Blueprint $table): void {
            $table->dropForeign(['owner_user_id']);
            $table->dropForeign(['verified_by']);
            $table->dropColumn(['owner_user_id','terms_accepted_at','terms_version','submitted_at','verified_at','verified_by','restriction_reason']);
        });
        DB::statement("ALTER TABLE tenants ALTER COLUMN status SET DEFAULT 'pending'");
    }
};
