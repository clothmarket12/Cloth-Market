-- Run while connected as clothhub_app using the disposable CI-only password.
DO $$
DECLARE r record;
BEGIN
  SELECT session_user AS session_name, current_user AS current_name,
         rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolinherit
    INTO r
    FROM pg_roles WHERE rolname = current_user;

  IF r.session_name <> 'clothhub_app' OR r.current_name <> 'clothhub_app' THEN
    RAISE EXCEPTION 'Expected session/current_user clothhub_app, got % / %', r.session_name, r.current_name;
  END IF;
  IF r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit THEN
    RAISE EXCEPTION 'CI application role has forbidden elevated attributes';
  END IF;
  IF has_schema_privilege(current_user, 'public', 'CREATE') THEN
    RAISE EXCEPTION 'CI application role unexpectedly has CREATE on public schema';
  END IF;
  IF has_table_privilege(current_user, 'migrations', 'INSERT') THEN
    RAISE EXCEPTION 'CI application role can write migrations table';
  END IF;
  IF NOT has_table_privilege(current_user, 'products', 'SELECT')
     OR NOT has_table_privilege(current_user, 'products', 'INSERT') THEN
    RAISE EXCEPTION 'CI application role is missing expected product runtime privileges';
  END IF;
  IF NOT pg_has_role(current_user, 'clothhub_test_app', 'MEMBER') THEN
    RAISE EXCEPTION 'CI application role cannot enter the explicit RLS test role';
  END IF;
END $$;
SELECT current_user AS verified_runtime_role, session_user AS verified_login_role;
