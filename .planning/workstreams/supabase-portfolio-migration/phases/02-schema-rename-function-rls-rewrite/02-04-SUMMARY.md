---
phase: 02-schema-rename-function-rls-rewrite
plan: 04
subsystem: database
tags: [supabase, postgres, rls, verification-tooling, supabase-js, ops-scripts]

# Dependency graph
requires:
  - phase: 02-schema-rename-function-rls-rewrite (Plan 01)
    provides: "rename-map.generated.json — the tables/functions/types rename map this plan's tooling consumes as its single source of truth"
provides:
  - "03-verify-post-apply.sql + 03-run-verify.mjs — SQL-level stale-reference/RLS-enabled verification suite, driven entirely by rename-map.generated.json"
  - "04-rls-smoke-test.js — authenticated owner-vs-non-owner CRUD smoke test against every ziko_* table with a user_id column"
affects: ["02-05 (scratch-project dry run)", "02-07 (portfolio real apply)"]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Rename-map-driven verification — every check builds its table/function alternation list from rename-map.generated.json at runtime, never a hardcoded duplicate list"
    - "\"-- QUERY: <name>\" marker-delimited SQL files parsed by a companion .mjs wrapper (matches Plan 01's 01-generate-rename-map.sql/.mjs pair)"
    - "Explicit --project-url/--service-role-key (never a bare SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY env var) for any ops script that can touch a live Supabase project"
    - "Hard-verify auth.getUser() after every signInWithPassword before using that session for an RLS assertion — a failed/ambiguous sign-in must never silently fall through to an apikey-privileged (RLS-bypassing) request"

key-files:
  created:
    - scripts/portfolio-migration/03-verify-post-apply.sql
    - scripts/portfolio-migration/03-run-verify.mjs
    - scripts/portfolio-migration/04-rls-smoke-test.js
  modified: []

key-decisions:
  - "03-run-verify.mjs uses the same Supabase-CLI-linked --project-ref transport as Plan 01's 01-generate-rename-map.mjs (temp-file SQL, sequential execution to avoid a known CLI telemetry.json race) — raw SQL execution needs a CLI-linked project ref, not a bare URL+key pair"
  - "04-rls-smoke-test.js determines user_id column presence via SELECT user_id LIMIT 0 + admin client (catching Postgres 42703) instead of a literal information_schema.columns query — this script only ever receives --project-url/--service-role-key (no CLI project-ref), so it has no raw-SQL transport available; the admin client bypasses RLS and needs no existing data, so it is accurate regardless of table contents"
  - "Added an optional --publishable-key flag (not in the plan's literal required-flags list) for 04-rls-smoke-test.js's pre-sign-in client, falling back to --service-role-key with a loud warning if omitted — using the service-role key as the sole apikey for user sign-in is a real RLS-bypass risk if sign-in ever fails silently, so every session is now hard-verified via auth.getUser() before use regardless of which key was used to construct the base client (see Deviations)"

requirements-completed: [SCHEMA-03, SCHEMA-04]

# Metrics
duration: 15min
completed: 2026-09-22
---

# Phase 2 Plan 04: Post-Apply Verification Tooling Summary

**Rename-map-driven SQL stale-reference/RLS-enabled grep (03-verify-post-apply.sql + 03-run-verify.mjs) and an authenticated owner-vs-non-owner RLS smoke test (04-rls-smoke-test.js), both reusable unmodified against the scratch project (Plan 05) and `portfolio` (Plan 07)**

## Performance

- **Duration:** ~15 min
- **Started:** 2026-09-22T19:05:00+02:00 (approx.)
- **Completed:** 2026-09-22T19:10:15+02:00
- **Tasks:** 2 completed
- **Files modified:** 3 created

## Accomplishments
- Built a 5-query SQL verification suite (`03-verify-post-apply.sql`) covering stale references in `pg_policies`, `pg_proc.prosrc`, and `pg_get_triggerdef` (triggers extended per Pitfall 2/3), plus RLS-enabled and exact table-count checks
- Built `03-run-verify.mjs`, which builds its table/function alternation strings from `rename-map.generated.json` at runtime — no hardcoded duplicate name list anywhere in the script — and exits non-zero with a per-check pass/fail summary on any finding
- Built `04-rls-smoke-test.js`, imitating `backend/api/test/rls/fixtures.ts` + `workout-programs.spec.ts`'s owner-inserts/non-owner-selects-zero-rows pattern against every table in the rename map, with explicit skip-logging for tables lacking a `user_id` column
- Both scripts accept an explicit, non-`ziko`-implying project target (`--project-ref` for the SQL suite; `--project-url`/`--service-role-key` for the smoke test) and both `--help` invocations exit 0 with no live connection attempt, confirmed by direct execution

## Task Commits

Each task was committed atomically:

1. **Task 1: Build the SQL stale-reference/RLS-enabled verification suite, driven by the rename map** - `081514c3` (feat)
2. **Task 2: Build the authenticated owner-vs-non-owner RLS smoke test** - `469f4657` (feat)

**Plan metadata:** committed alongside this SUMMARY.md (see final commit)

## Files Created/Modified
- `scripts/portfolio-migration/03-verify-post-apply.sql` - 5 read-only query classes (stale policies, stale function bodies, stale triggers, RLS-not-enabled, table count), parameterized via `__TABLE_ALTERNATION__`/`__FUNCTION_ALTERNATION__` markers substituted at runtime
- `scripts/portfolio-migration/03-run-verify.mjs` - builds full alternation strings from `rename-map.generated.json`, runs all 5 queries against an explicit `--project-ref` via the Supabase CLI, exits non-zero with a per-check summary
- `scripts/portfolio-migration/04-rls-smoke-test.js` - authenticated owner-vs-non-owner CRUD smoke test against every `ziko_*` table with a `user_id` column, accepting explicit `--project-url`/`--service-role-key`

## Decisions Made
- **Transport split by design, not oversight:** `03-run-verify.mjs` needs true raw-SQL access (5 arbitrary `pg_catalog` queries), so it reuses Plan 01's proven CLI-linked `--project-ref` transport. `04-rls-smoke-test.js` only ever needs PostgREST-shaped CRUD (insert/select as a specific authenticated user), so it uses the Supabase JS client with explicit `--project-url`/`--service-role-key` instead — matching each script's actual data-access need rather than forcing one transport onto both.
- **`user_id` column check via `SELECT ... LIMIT 0` + error inspection, not literal `information_schema.columns` SQL:** `04-rls-smoke-test.js` has no CLI-linked project ref (only a URL + keys), so there is no raw-SQL transport available to it; a service-role key is not a Postgres password and cannot open a direct `pg` connection. This is documented in the script's header as an explicit design note, not a silent substitution.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 2 - Missing Critical] Added a hard post-sign-in identity verification + optional `--publishable-key` flag to `04-rls-smoke-test.js`**
- **Found during:** Task 2 (RLS smoke test implementation)
- **Issue:** The plan's literal required-flags list is only `--project-url`/`--service-role-key` — no anon/publishable key. `fixtures.ts`'s proven pattern uses three distinct keys (URL, publishable, service-role): the service-role key is reserved for admin actions (`createUser`/`deleteUser`) and a separate publishable key is the base client for user sign-in. Constructing the pre-sign-in client with the service-role key as its sole `apikey` is a real correctness/security risk for a script whose entire purpose is proving RLS enforcement: if `signInWithPassword` were ever to fail silently or return an ambiguous session, a naive client could fall through to issuing subsequent requests under the service-role-privileged `apikey`, bypassing RLS entirely and producing a false "pass" on the exact property this script exists to prove.
- **Fix:** Added an optional `--publishable-key <key>` flag (falls back to `--service-role-key` with a loud `console.warn` if omitted, so the plan's literal two-flag interface still works standalone). Regardless of which key was used to construct the pre-sign-in client, every session is now hard-verified via `auth.getUser()` — confirming the returned user id matches the just-created test user — before that client is ever used for an insert/select assertion. A failed or mismatched verification throws immediately rather than silently proceeding.
- **Files modified:** `scripts/portfolio-migration/04-rls-smoke-test.js`
- **Verification:** `node scripts/portfolio-migration/04-rls-smoke-test.js --help` exits 0; missing required flags exits 1 with the correct error message, no live connection attempted in either case (confirmed by direct execution).
- **Committed in:** `469f4657` (Task 2 commit)

---

**Total deviations:** 1 auto-fixed (1 missing critical / Rule 2)
**Impact on plan:** Strengthens the exact safety property SCHEMA-03/04's exit gate exists to prove (real RLS behavior, not "no error at apply time" — CONTEXT.md's Claude's Discretion note); the plan's required `--project-url`/`--service-role-key` two-flag interface still works standalone with no publishable key supplied. No scope creep — no new files, no new dependency.

## Issues Encountered
None.

## User Setup Required
None - no external service configuration required. Neither script connects to a live project in this plan; first real execution against the scratch project happens in Plan 05.

## Next Phase Readiness
- Both verification artifacts exist, are driven entirely by `rename-map.generated.json` (no hardcoded duplicate name lists — confirmed by reading both scripts' source), and accept an explicit non-`ziko`-implying project target.
- Neither script has been run against a live project yet (by design — `--help`/arg-validation only, per this plan's scope). Plan 05's scratch-project dry run is the first real invocation and the first point at which any live finding (stale reference, missing RLS, RLS leak) would surface.
- No blockers for Plan 05.

---
*Phase: 02-schema-rename-function-rls-rewrite*
*Completed: 2026-09-22*

## Self-Check: PASSED

- FOUND: scripts/portfolio-migration/03-verify-post-apply.sql
- FOUND: scripts/portfolio-migration/03-run-verify.mjs
- FOUND: scripts/portfolio-migration/04-rls-smoke-test.js
- FOUND commit: 081514c3
- FOUND commit: 469f4657
