-- SYS2-TST-005 / SYS2-ADM-001: the admin console's plan CRUD (AdminPlanService
-- createPlan/updatePlan) writes the plans table DIRECTLY via the app role's
-- connection, but migration 013 only ever granted SELECT on plans to
-- `clothmarket`. The browser tier's plan-creation flow is the first path to
-- exercise the write via the least-privilege role, where it failed with
-- "permission denied for table plans". Add the write grants the admin plan
-- management surface requires (the platform lane is authorized by the
-- controller's requireAdmin, not by table privileges).
GRANT INSERT, UPDATE, DELETE ON plans TO clothmarket;
