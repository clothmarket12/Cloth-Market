<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::create('tenant_onboarding_idempotency', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->uuid('tenant_id');
            $table->uuid('user_id');
            $table->string('idempotency_key', 120);
            $table->char('request_hash', 64);
            $table->uuid('submission_id');
            $table->timestampsTz();
            $table->foreign('user_id')->references('id')->on('users')->restrictOnDelete();
            $table->foreign(['tenant_id', 'submission_id'])
                ->references(['tenant_id', 'id'])->on('tenant_onboarding_submissions')->restrictOnDelete();
            $table->unique(['tenant_id', 'user_id', 'idempotency_key'], 'uq_tenant_onboarding_idem');
            $table->index(['tenant_id', 'created_at']);
        });

        DB::unprepared(<<<'SQL'
            CREATE OR REPLACE FUNCTION clothhub_guard_legal_entity_status() RETURNS trigger
            LANGUAGE plpgsql AS $$
            DECLARE
                actor_id uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
                tenant_context uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
                platform_action boolean := COALESCE(current_setting('app.platform_review', true), '') = '1';
                is_platform_reviewer boolean;
                is_change_request_owner boolean;
            BEGIN
                is_platform_reviewer := EXISTS (
                    SELECT 1 FROM platform_memberships pm
                    WHERE pm.user_id = actor_id
                      AND pm.status = 'active'
                      AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
                      AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
                      AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP)
                );
                is_change_request_owner := tenant_context = NEW.tenant_id
                    AND EXISTS (
                        SELECT 1 FROM tenant_memberships tm
                        WHERE tm.tenant_id = NEW.tenant_id AND tm.user_id = actor_id
                          AND tm.role_key = 'owner' AND tm.status = 'active'
                    )
                    AND EXISTS (
                        SELECT 1 FROM tenant_onboarding_reviews r
                        WHERE r.tenant_id = NEW.tenant_id AND r.decision = 'request_changes'
                          AND (r.reviewed_at, r.id) = (
                              SELECT r2.reviewed_at, r2.id FROM tenant_onboarding_reviews r2
                              WHERE r2.tenant_id = NEW.tenant_id
                              ORDER BY r2.reviewed_at DESC, r2.id DESC LIMIT 1
                          )
                    );

                IF platform_action THEN
                    IF NOT is_platform_reviewer THEN
                        RAISE EXCEPTION 'Active platform reviewer required for legal entity review changes'
                            USING ERRCODE = '42501';
                    END IF;
                    IF (to_jsonb(NEW) - ARRAY['status','updated_at'])
                       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','updated_at']) THEN
                        RAISE EXCEPTION 'Platform review may change legal entity status only'
                            USING ERRCODE = '42501';
                    END IF;
                    IF NEW.status IS DISTINCT FROM OLD.status
                       AND NOT (OLD.status = 'pending_review' AND NEW.status IN ('active','restricted')) THEN
                        RAISE EXCEPTION 'Invalid legal entity platform-review status transition'
                            USING ERRCODE = '42501';
                    END IF;
                ELSE
                    IF NOT is_change_request_owner
                       OR OLD.status <> 'restricted'
                       OR NEW.status <> 'pending_review' THEN
                        RAISE EXCEPTION 'Legal entity may only be updated by its owner during an allowed resubmission'
                            USING ERRCODE = '42501';
                    END IF;
                    IF (to_jsonb(NEW) - ARRAY['legal_name','business_type','registration_number','tax_identifier','base_currency','registered_address','status','updated_at'])
                       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['legal_name','business_type','registration_number','tax_identifier','base_currency','registered_address','status','updated_at']) THEN
                        RAISE EXCEPTION 'Owner resubmission may only update the reviewed legal profile fields'
                            USING ERRCODE = '42501';
                    END IF;
                END IF;
                RETURN NEW;
            END; $$;
            DROP TRIGGER IF EXISTS trg_legal_entity_status_guard ON legal_entities;
            CREATE TRIGGER trg_legal_entity_status_guard
              BEFORE UPDATE ON legal_entities
              FOR EACH ROW EXECUTE FUNCTION clothhub_guard_legal_entity_status();

            CREATE OR REPLACE FUNCTION clothhub_guard_tenant_review_fields() RETURNS trigger
            LANGUAGE plpgsql AS $$
            DECLARE
                actor_id uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
                tenant_context uuid := NULLIF(current_setting('app.tenant_id', true), '')::uuid;
                platform_action boolean := COALESCE(current_setting('app.platform_review', true), '') = '1';
                is_platform_reviewer boolean;
                is_change_request_owner boolean;
            BEGIN
                is_platform_reviewer := EXISTS (
                    SELECT 1 FROM platform_memberships pm
                    WHERE pm.user_id = actor_id
                      AND pm.status = 'active'
                      AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
                      AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
                      AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP)
                );
                is_change_request_owner := tenant_context = NEW.id
                    AND EXISTS (
                        SELECT 1 FROM tenant_memberships tm
                        WHERE tm.tenant_id = NEW.id AND tm.user_id = actor_id
                          AND tm.role_key = 'owner' AND tm.status = 'active'
                    )
                    AND EXISTS (
                        SELECT 1 FROM tenant_onboarding_reviews r
                        WHERE r.tenant_id = NEW.id AND r.decision = 'request_changes'
                          AND (r.reviewed_at, r.id) = (
                              SELECT r2.reviewed_at, r2.id FROM tenant_onboarding_reviews r2
                              WHERE r2.tenant_id = NEW.id
                              ORDER BY r2.reviewed_at DESC, r2.id DESC LIMIT 1
                          )
                    );

                IF platform_action THEN
                    IF NOT is_platform_reviewer THEN
                        RAISE EXCEPTION 'Active platform reviewer required for tenant review changes'
                            USING ERRCODE = '42501';
                    END IF;
                    IF (to_jsonb(NEW) - ARRAY['status','verified_at','verified_by','restriction_reason','updated_at'])
                       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','verified_at','verified_by','restriction_reason','updated_at']) THEN
                        RAISE EXCEPTION 'Platform review may change onboarding status and verification audit fields only'
                            USING ERRCODE = '42501';
                    END IF;
                    IF NEW.status IS DISTINCT FROM OLD.status
                       AND NOT (OLD.status = 'pending_review' AND NEW.status IN ('active','restricted')) THEN
                        RAISE EXCEPTION 'Invalid tenant platform-review status transition'
                            USING ERRCODE = '42501';
                    END IF;
                ELSE
                    IF NEW.status IS DISTINCT FROM OLD.status THEN
                        IF NOT (OLD.status = 'restricted' AND NEW.status = 'pending_review' AND is_change_request_owner) THEN
                            RAISE EXCEPTION 'Tenant status may only be changed by platform review or allowed owner resubmission'
                                USING ERRCODE = '42501';
                        END IF;
                    END IF;
                    IF NEW.verified_at IS DISTINCT FROM OLD.verified_at
                       OR NEW.verified_by IS DISTINCT FROM OLD.verified_by
                       OR NEW.restriction_reason IS DISTINCT FROM OLD.restriction_reason THEN
                        RAISE EXCEPTION 'Tenant verification and restriction audit fields are platform-controlled'
                            USING ERRCODE = '42501';
                    END IF;
                    IF (to_jsonb(NEW) - ARRAY['display_name','status','submitted_at','terms_accepted_at','terms_version','updated_at'])
                       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['display_name','status','submitted_at','terms_accepted_at','terms_version','updated_at']) THEN
                        RAISE EXCEPTION 'Owner resubmission may only update the tenant profile and terms fields'
                            USING ERRCODE = '42501';
                    END IF;
                END IF;
                RETURN NEW;
            END; $$;
            DROP TRIGGER IF EXISTS trg_tenants_review_fields_guard ON tenants;
            CREATE TRIGGER trg_tenants_review_fields_guard
              BEFORE UPDATE ON tenants
              FOR EACH ROW EXECUTE FUNCTION clothhub_guard_tenant_review_fields();

            CREATE OR REPLACE FUNCTION clothhub_guard_onboarding_submission_update() RETURNS trigger
            LANGUAGE plpgsql AS $$
            DECLARE
                actor_id uuid := NULLIF(current_setting('app.user_id', true), '')::uuid;
                platform_action boolean := COALESCE(current_setting('app.platform_review', true), '') = '1';
                allowed_reviewer boolean;
            BEGIN
                allowed_reviewer := platform_action AND EXISTS (
                    SELECT 1 FROM platform_memberships pm
                    WHERE pm.user_id = actor_id
                      AND pm.status = 'active'
                      AND pm.role_key IN ('platform_super_admin','platform_tenant_verifier')
                      AND (pm.effective_from IS NULL OR pm.effective_from <= CURRENT_TIMESTAMP)
                      AND (pm.effective_to IS NULL OR pm.effective_to > CURRENT_TIMESTAMP)
                );
                IF NOT allowed_reviewer THEN
                    RAISE EXCEPTION 'Only an active platform reviewer may change a submission decision'
                        USING ERRCODE = '42501';
                END IF;
                IF (to_jsonb(NEW) - ARRAY['status','updated_at'])
                   IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','updated_at']) THEN
                    RAISE EXCEPTION 'Onboarding submission snapshots are immutable'
                        USING ERRCODE = '42501';
                END IF;
                IF OLD.status <> 'pending_review'
                   OR NEW.status NOT IN ('approved','changes_requested','rejected') THEN
                    RAISE EXCEPTION 'Invalid onboarding submission decision transition'
                        USING ERRCODE = '42501';
                END IF;
                RETURN NEW;
            END; $$;
            DROP TRIGGER IF EXISTS trg_onboarding_submission_update_guard ON tenant_onboarding_submissions;
            CREATE TRIGGER trg_onboarding_submission_update_guard
              BEFORE UPDATE ON tenant_onboarding_submissions
              FOR EACH ROW EXECUTE FUNCTION clothhub_guard_onboarding_submission_update();
            SQL);
    }

    public function down(): void
    {
        DB::statement('DROP TRIGGER IF EXISTS trg_onboarding_submission_update_guard ON tenant_onboarding_submissions');
        DB::statement('DROP FUNCTION IF EXISTS clothhub_guard_onboarding_submission_update()');
        DB::statement('DROP TRIGGER IF EXISTS trg_tenants_review_fields_guard ON tenants');
        DB::statement('DROP FUNCTION IF EXISTS clothhub_guard_tenant_review_fields()');
        DB::statement('DROP TRIGGER IF EXISTS trg_legal_entity_status_guard ON legal_entities');
        DB::statement('DROP FUNCTION IF EXISTS clothhub_guard_legal_entity_status()');
        Schema::dropIfExists('tenant_onboarding_idempotency');
    }
};
