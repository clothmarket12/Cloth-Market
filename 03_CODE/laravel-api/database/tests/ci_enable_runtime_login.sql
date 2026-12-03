-- Disposable CI database only. Never run this credential setup in production.
-- The runtime role receives LOGIN only in this ephemeral PostgreSQL service.
-- NOINHERIT remains enabled; tests may SET LOCAL ROLE clothhub_test_app explicitly.
ALTER ROLE clothhub_app LOGIN PASSWORD 'clothhub_ci_test_only';
GRANT clothhub_test_app TO clothhub_app;
