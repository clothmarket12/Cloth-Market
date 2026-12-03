<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * SYS5-LAR-008: runtime/CI assertion that the starter tenant schema has Row
 * Level Security ENABLED and FORCED, and that the connection runs under a
 * non-superuser, NOBYPASSRLS runtime role.
 *
 * This turns the manual reference SQL (database/reference/rls_app_role_policies.sql,
 * rls_m2_identity_tenant_policies.sql, grant_runtime_role.sql) into a verifiable
 * gate: `php artisan app:verify-rls` fails loudly (exit code 1) when any
 * tenant table is missing, lacks RLS, or the runtime role can bypass RLS.
 *
 * The command runs SELECTs only; it must execute as the restricted runtime
 * role (clothhub_app), never as a migration/admin login.
 */
class VerifyRls extends Command
{
    protected $signature = 'app:verify-rls {--connection= : Database connection to verify (defaults to the application connection)}';

    protected $description = 'Verify RLS is enabled and forced on tenant tables and the runtime role cannot bypass RLS';

    /**
     * Tenant tables whose RLS state must be verified. This is the union of
     * database/reference/rls_app_role_policies.sql and the tenants/
     * tenant_memberships policies from rls_m2_identity_tenant_policies.sql.
     */
    private const TENANT_TABLES = [
        'tenants', 'tenant_memberships',
        'branches', 'devices', 'products', 'product_variants', 'product_media', 'product_reviews',
        'membership_branch_access', 'legal_entities', 'stock_locations', 'inventory_balances',
        'offline_stock_quota_leases', 'offline_stock_quota_lease_lines', 'sync_commands',
        'outbox_messages', 'idempotency_keys',
        'product_categories', 'product_brands', 'product_collections', 'product_attribute_definitions',
        'product_variant_attribute_values', 'product_localizations', 'product_size_charts', 'product_size_chart_rows',
        'price_books', 'price_book_entries', 'product_barcodes', 'barcode_print_templates', 'product_channel_listings',
    ];

    public function handle(): int
    {
        $connection = $this->option('connection') ?: (string) config('database.default');
        $problems = [];

        // 1. The connection must run under the restricted runtime role, and the
        //    effective role must match the configured username (no SET ROLE
        //    elevation silently active).
        $expectedRole = (string) config("database.connections.{$connection}.username");
        $session = DB::connection($connection)->selectOne('select current_user as role_name, session_user as session_name');
        if ($session === null || (string) $session->role_name !== $expectedRole || (string) $session->session_name !== $expectedRole) {
            $actual = $session ? "current_user={$session->role_name}, session_user={$session->session_name}" : 'unknown';
            $problems[] = "Runtime role mismatch: expected {$expectedRole} but got {$actual}.";
        } else {
            $this->info("PASS: runtime role is {$expectedRole} (current_user = session_user).");
        }

        // 2. The runtime role must be non-superuser, NOBYPASSRLS and must not
        //    create databases or roles.
        $roleOk = true;
        $roleRow = DB::connection($connection)->selectOne(
            'select rolname, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole from pg_catalog.pg_roles where rolname = current_user'
        );
        if ($roleRow === null) {
            $roleOk = false;
            $problems[] = 'Could not resolve pg_roles entry for current_user.';
        } else {
            if ((bool) $roleRow->rolsuper) {
                $roleOk = false;
                $problems[] = "Runtime role {$roleRow->rolname} is SUPERUSER; it must be non-owner, non-superuser.";
            }
            if ((bool) $roleRow->rolbypassrls) {
                $roleOk = false;
                $problems[] = "Runtime role {$roleRow->rolname} has BYPASSRLS; NOBYPASSRLS is mandatory for the runtime connection.";
            }
            if ((bool) $roleRow->rolcreatedb || (bool) $roleRow->rolcreaterole) {
                $roleOk = false;
                $problems[] = "Runtime role {$roleRow->rolname} has CREATEDB/CREATEROLE; the runtime role must hold neither.";
            }
            if ($roleOk) {
                $this->info("PASS: pg_roles reports {$roleRow->rolname} rolsuper=false, rolbypassrls=false, rolcreatedb=false, rolcreaterole=false.");
            }
        }

        // 3. Every tenant table must exist in the connection's schema with RLS
        //    ENABLED and FORCED (relrowsecurity + relforcerowsecurity).
        $expected = self::TENANT_TABLES;
        $rows = DB::connection($connection)->select(
            'select c.relname, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
             from pg_catalog.pg_class c
             join pg_catalog.pg_namespace n on n.oid = c.relnamespace
             where n.nspname = current_schema() and c.relkind = \'r\' and c.relname = ANY(?::text[])',
            ['{'.implode(',', $expected).'}']
        );

        $found = [];
        foreach ($rows as $row) {
            $found[$row->relname] = $row;
        }
        foreach ($expected as $table) {
            if (! isset($found[$table])) {
                $problems[] = "Tenant table {$table} is missing from schema current_schema() — migrations or RLS provisioning are incomplete.";
                continue;
            }
            $state = $found[$table];
            if (! (bool) $state->rls_enabled) {
                $problems[] = "Tenant table {$table} does not have row level security ENABLED.";
            }
            if (! (bool) $state->rls_forced) {
                $problems[] = "Tenant table {$table} does not have row level security FORCED (table owner bypass is still possible).";
            }
        }

        if ($problems === []) {
            $this->info('PASS: all '.count($expected).' tenant tables have RLS enabled and forced.');
        }

        if ($problems !== []) {
            $this->error('app:verify-rls FAILED:');
            foreach ($problems as $problem) {
                $this->error(' - '.$problem);
            }

            return self::FAILURE;
        }

        $this->info('PASS: app:verify-rls — tenant RLS enabled+forced and runtime role is NOBYPASSRLS.');

        return self::SUCCESS;
    }
}
