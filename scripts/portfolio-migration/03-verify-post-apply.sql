-- ============================================================================
-- 03-verify-post-apply.sql
--
-- Post-apply verification suite — five read-only query classes proving (not
-- just asserting) that a target project's ziko_* schema has zero stale
-- unprefixed references and RLS correctly enabled. Contains SELECT/COUNT
-- statements only — no DROP/ALTER/CREATE/INSERT/UPDATE/DELETE statement
-- appears anywhere below. Safe to run against a live production database.
--
-- Consumed by 03-run-verify.mjs, which parses this file for the five named
-- query blocks below (delimited by "-- QUERY: <name>" marker comments),
-- substitutes the "-- GENERATED-ALTERNATION" marker lines with the full
-- table/function alternation strings built at runtime from
-- rename-map.generated.json, and runs each query against an explicit
-- target project (never a bare SUPABASE_URL-implied "ziko" default).
--
-- The alternation placeholders below (__TABLE_ALTERNATION__,
-- __FUNCTION_ALTERNATION__) are illustrative — 03-run-verify.mjs replaces
-- them with the full \y(...)\y alternation generated from every key in
-- rename-map.generated.json.tables / .functions at runtime. They are never
-- run literally as-is.
-- ============================================================================

-- QUERY: stale_policies
-- RLS policies on any ziko_* table whose USING/WITH CHECK clause still
-- references an old, unprefixed table name. Expect 0 rows.
SELECT schemaname, tablename, policyname, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename LIKE 'ziko_%'
  AND (
    qual ~* '__TABLE_ALTERNATION__'
    OR with_check ~* '__TABLE_ALTERNATION__'
  );

-- QUERY: stale_functions
-- Function bodies (ziko_-prefixed functions only) that still reference an
-- old, unprefixed table or function name. Expect 0 rows.
SELECT p.proname, p.prosrc
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname LIKE 'ziko_%'
  AND (
    p.prosrc ~* '__TABLE_ALTERNATION__'
    OR p.prosrc ~* '__FUNCTION_ALTERNATION__'
  );

-- QUERY: stale_triggers
-- Trigger definitions (via pg_get_triggerdef, extended per Pitfall 2/3 to
-- the post-apply check as well as the pre-apply D-04 check) that still
-- reference an old, unprefixed table or function name. Excludes internal
-- triggers (tgisinternal). Expect 0 rows.
SELECT t.tgname, c.relname AS table_name, pg_get_triggerdef(t.oid) AS def
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND NOT t.tgisinternal
  AND c.relname LIKE 'ziko_%'
  AND (
    pg_get_triggerdef(t.oid) ~* '__TABLE_ALTERNATION__'
    OR pg_get_triggerdef(t.oid) ~* '__FUNCTION_ALTERNATION__'
  );

-- QUERY: rls_not_enabled
-- Every ziko_* table must have row-level security enabled. Expect 0 rows.
SELECT relname, relrowsecurity, relforcerowsecurity
FROM pg_class
WHERE relnamespace = 'public'::regnamespace
  AND relname LIKE 'ziko_%'
  AND relrowsecurity IS NOT TRUE;

-- QUERY: table_count
-- Exact count of ziko_* tables in the public schema. Expect exactly the
-- table count recorded in rename-map.generated.json (99 at the time this
-- suite was written — 03-run-verify.mjs compares against the live map, not
-- a hardcoded number).
SELECT count(*) AS table_count
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename LIKE 'ziko_%';
