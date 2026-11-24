-- 026_add_manager_role.sql
-- Standalone migration so 'manager' enum value is committed before 027 or app code uses it (F-054).

ALTER TYPE role_name ADD VALUE IF NOT EXISTS 'manager';
