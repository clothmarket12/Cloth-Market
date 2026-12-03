<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/** Proves the suite's default application connection is the restricted runtime login. */
final class RuntimeDatabaseRoleTest extends TestCase
{
    public function test_default_application_connection_is_the_restricted_runtime_role(): void
    {
        $expected = (string) env('CLOTHHUB_EXPECTED_DB_ROLE', 'clothhub_app');
        $role = DB::selectOne(<<<'SQL'
            SELECT session_user AS session_name, current_user AS current_name,
                   r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole, r.rolinherit,
                   has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_schema,
                   has_table_privilege(current_user, 'migrations', 'INSERT') AS can_write_migrations,
                   pg_has_role(current_user, 'clothhub_test_app', 'MEMBER') AS can_enter_test_role
            FROM pg_roles r WHERE r.rolname = current_user
            SQL);

        $this->assertSame($expected, $role->session_name);
        $this->assertSame($expected, $role->current_name);
        $this->assertFalse((bool) $role->rolsuper);
        $this->assertFalse((bool) $role->rolbypassrls);
        $this->assertFalse((bool) $role->rolcreatedb);
        $this->assertFalse((bool) $role->rolcreaterole);
        $this->assertFalse((bool) $role->rolinherit);
        $this->assertFalse((bool) $role->can_create_schema);
        $this->assertFalse((bool) $role->can_write_migrations);
        $this->assertTrue((bool) $role->can_enter_test_role);
    }
}
