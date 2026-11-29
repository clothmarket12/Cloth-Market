-- 061_marketplace_search_drop_legacy.sql
-- PERF-009 (4.9) contract step: drop the legacy offset-based
-- marketplace_search overloads AFTER the API deploy with the keyset
-- controller (060) is live and old instances are drained.
--
-- Deployment ordering (DB-012 expand/contract): run this file only in a
-- later migrate:super pass, never in the same release as 060's deploy —
-- pre-upgrade API instances fall back to the 4-arg overload on 42883 and
-- would 500 once it is gone (see docs/Deployment-Runbook.md).

DROP FUNCTION IF EXISTS marketplace_search(text, integer, text, integer);
DROP FUNCTION IF EXISTS marketplace_search(text, integer, text);
DROP FUNCTION IF EXISTS marketplace_search(text, integer);
