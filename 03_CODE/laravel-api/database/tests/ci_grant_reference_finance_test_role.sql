-- Run in the disposable full-reference database after SQL overlay 006.
-- The test role can inspect records and call the guarded posting function, but cannot update journal status.
GRANT USAGE ON SCHEMA public TO clothhub_test_app;
GRANT SELECT, INSERT ON journals TO clothhub_test_app;
GRANT SELECT, INSERT ON journal_lines TO clothhub_test_app;
GRANT SELECT ON fiscal_periods TO clothhub_test_app;
GRANT UPDATE (description) ON journal_lines TO clothhub_test_app;
GRANT EXECUTE ON FUNCTION public.clothhub_post_journal(uuid,uuid) TO clothhub_test_app;
