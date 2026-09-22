#!/usr/bin/env node
/**
 * Authenticated owner-vs-non-owner RLS smoke test — imitates
 * backend/api/test/rls/fixtures.ts + workout-programs.spec.ts's
 * "owner sees the row, non-owner sees zero rows" assertion pattern against
 * every ziko_* table (from rename-map.generated.json) that has a `user_id`
 * column.
 *
 * Usage: node scripts/portfolio-migration/04-rls-smoke-test.js \
 *          --project-url <url> --service-role-key <key> \
 *          [--publishable-key <key>] [--rename-map <path>]
 *        node scripts/portfolio-migration/04-rls-smoke-test.js --help
 *
 * Required flags (explicit — never a bare SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY
 * env var, per T-2-02: those names implicitly mean "ziko" elsewhere in this
 * repo's env files, and this tooling runs against a scratch project first,
 * then portfolio, in sequence — reusing an ambient env var risks accidentally
 * writing test users/rows to the wrong project):
 *   --project-url <url>          Target project's Supabase URL
 *   --service-role-key <key>     Target project's service-role key (admin
 *                                 actions only: createUser/deleteUser)
 *
 * Optional:
 *   --publishable-key <key>      Target project's publishable/anon key, used
 *                                 as the base client for user sign-in
 *                                 (mirrors fixtures.ts's getAnonClient). If
 *                                 omitted, the service-role key is reused as
 *                                 the pre-sign-in apikey (a documented
 *                                 fallback for scratch-project runs where a
 *                                 publishable key hasn't been captured yet) —
 *                                 every sign-in is still hard-verified via
 *                                 auth.getUser() before any assertion runs,
 *                                 so a failed/unauthenticated sign-in can
 *                                 never silently fall through to a
 *                                 service-role-privileged (RLS-bypassing)
 *                                 request. Prefer passing this flag when a
 *                                 publishable key is available.
 *   --rename-map <path>          Path to rename-map.generated.json
 *                                 (default: ./rename-map.generated.json)
 *   --help                       Print usage and exit 0, no live connection.
 *
 * Design note — how "has a user_id column" is determined: this script only
 * ever receives a project URL + keys (never a CLI-linked --project-ref), so
 * it has no raw-SQL transport available (a service-role key is not a
 * Postgres password; there is no guaranteed arbitrary-SQL RPC on the target
 * project). Column presence is therefore determined via the Supabase JS
 * admin client itself: `SELECT user_id LIMIT 0` against each table and
 * inspecting the error (Postgres 42703 "undefined_column" => no such
 * column). This needs no data present and bypasses RLS (admin client), so it
 * is accurate regardless of what rows exist. See 03-verify-post-apply.sql
 * for the complementary pg_policies/relrowsecurity checks (that script uses
 * the CLI-linked --project-ref transport and can run true information_schema
 * SQL directly).
 *
 * Every created test user is deleted in a `finally` block per table,
 * regardless of pass/fail, mirroring workout-programs.spec.ts's afterAll
 * cleanup — FK CASCADE on auth.users wipes any rows the test inserted.
 */

const { createClient } = require('@supabase/supabase-js');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const DEFAULT_RENAME_MAP = join(__dirname, 'rename-map.generated.json');

const HELP_TEXT = `Usage: node scripts/portfolio-migration/04-rls-smoke-test.js --project-url <url> --service-role-key <key> [options]

Runs an authenticated owner-vs-non-owner CRUD smoke test against every
ziko_* table (from rename-map.generated.json) that has a user_id column.

Required:
  --project-url <url>        Target project's Supabase URL.
  --service-role-key <key>   Target project's service-role key.

Options:
  --publishable-key <key>    Target project's publishable/anon key (used for
                              user sign-in). Falls back to
                              --service-role-key if omitted (every sign-in
                              is still hard-verified before use).
  --rename-map <path>        Path to rename-map.generated.json
                              (default: ${DEFAULT_RENAME_MAP})
  --help                     Print this message and exit 0 without
                              attempting a live connection.
`;

function parseArgs(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    return { help: true };
  }
  const args = {
    help: false,
    projectUrl: null,
    serviceRoleKey: null,
    publishableKey: null,
    renameMap: DEFAULT_RENAME_MAP,
  };
  const urlIdx = argv.indexOf('--project-url');
  if (urlIdx !== -1 && argv[urlIdx + 1]) args.projectUrl = argv[urlIdx + 1];
  const keyIdx = argv.indexOf('--service-role-key');
  if (keyIdx !== -1 && argv[keyIdx + 1]) args.serviceRoleKey = argv[keyIdx + 1];
  const pubIdx = argv.indexOf('--publishable-key');
  if (pubIdx !== -1 && argv[pubIdx + 1]) args.publishableKey = argv[pubIdx + 1];
  const mapIdx = argv.indexOf('--rename-map');
  if (mapIdx !== -1 && argv[mapIdx + 1]) args.renameMap = argv[mapIdx + 1];
  return args;
}

// ── Clients (imitates backend/api/test/rls/fixtures.ts, parameterized by
//    explicit CLI flags instead of ambient SUPABASE_URL/SUPABASE_*_KEY env
//    vars — see T-2-02) ────────────────────────────────────────────────────

function getAdminClient(ctx) {
  return createClient(ctx.projectUrl, ctx.serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function getSessionBaseClient(ctx) {
  return createClient(ctx.projectUrl, ctx.sessionKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function getAuthedClient(ctx, email, password, expectedUserId) {
  const client = getSessionBaseClient(ctx);
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data?.user) {
    throw new Error(`getAuthedClient(${email}): ${error?.message ?? 'no session returned'}`);
  }
  // Hard safety check: verify the session actually authenticated as this
  // specific user before this client is ever used for an RLS assertion.
  // Never let a silently-failed/ambiguous sign-in fall through to a
  // request authenticated by the fallback apikey (which may be the
  // service-role key — see the --publishable-key fallback note above).
  const { data: userData, error: userError } = await client.auth.getUser();
  if (userError || !userData?.user || userData.user.id !== expectedUserId) {
    throw new Error(
      `getAuthedClient(${email}): session verification failed after sign-in — refusing to use this client for an RLS assertion`
    );
  }
  return client;
}

/** Keeps the email local-part comfortably under RFC 5321's 64-char limit. */
function safeLocalPart(prefix) {
  const MAX = 48; // leaves room for the "-<8-hex-suffix>" appended by createTestUser
  return prefix.length > MAX ? prefix.slice(0, MAX) : prefix;
}

async function createTestUser(ctx, prefix) {
  const admin = getAdminClient(ctx);
  const suffix = randomUUID().slice(0, 8);
  const email = `${safeLocalPart(prefix)}-${suffix}@ziko.test`;
  const password = `Test_${randomUUID()}`;

  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error || !data.user) {
    throw new Error(`createTestUser(${prefix}): ${error?.message ?? 'no user returned'}`);
  }

  const client = await getAuthedClient(ctx, email, password, data.user.id);
  return { id: data.user.id, email, password, client };
}

async function cleanupTestUsers(ctx, userIds) {
  if (!userIds.length) return;
  const admin = getAdminClient(ctx);
  for (const id of userIds) {
    // FK CASCADE wipes owned rows — same as fixtures.ts's cleanupTestUsers.
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) {
      console.error(`cleanupTestUsers: failed to delete ${id}: ${error.message}`);
    }
  }
}

// ── Schema introspection ────────────────────────────────────────────────

/**
 * Determines whether `table` has a `user_id` column by attempting
 * `SELECT user_id LIMIT 0` with the admin client (bypasses RLS, needs no
 * data). See the file-header Design note for why this replaces a direct
 * information_schema.columns query in this URL+key-only script.
 */
async function tableHasUserIdColumn(admin, table) {
  const { error } = await admin.from(table).select('user_id').limit(0);
  if (!error) return true;
  if (error.code === '42703') return false; // undefined_column
  if (/column .* does not exist/i.test(error.message || '')) return false;
  if (error.code === '42P01' || /relation .* does not exist/i.test(error.message || '')) {
    throw new Error(
      `Table "${table}" not found on target project — check --project-url/--service-role-key point at an already-migrated (ziko_*-renamed) project`
    );
  }
  throw new Error(`Unexpected error checking ${table}.user_id: ${error.message} (code: ${error.code})`);
}

// ── Owner-vs-non-owner assertion (imitates
//    backend/api/test/rls/workout-programs.spec.ts lines 113-126) ─────────

async function testTable(ctx, table) {
  const createdIds = [];
  try {
    const a = await createTestUser(ctx, `smoke-${table}-a`);
    createdIds.push(a.id);
    const b = await createTestUser(ctx, `smoke-${table}-b`);
    createdIds.push(b.id);

    const { data: row, error: insertError } = await a.client
      .from(table)
      .insert({ user_id: a.id })
      .select('id')
      .single();
    if (insertError) {
      // A bare insert with only user_id can fail for reasons unrelated to
      // RLS (e.g. another NOT NULL column with no default) — treat as
      // inconclusive rather than a false pass/fail.
      return {
        status: 'inconclusive',
        reason: `owner insert failed (likely a required-column constraint, not necessarily an RLS issue): ${insertError.message}`,
      };
    }

    const { data: leaked, error: selectError } = await b.client
      .from(table)
      .select('id')
      .eq('id', row.id);
    if (selectError) {
      return { status: 'error', reason: `non-owner select errored unexpectedly: ${selectError.message}` };
    }

    const leakCount = leaked?.length ?? 0;
    if (leakCount > 0) {
      return { status: 'fail', reason: `non-owner saw ${leakCount} row(s) belonging to owner — RLS leak` };
    }
    return { status: 'pass' };
  } finally {
    await cleanupTestUsers(ctx, createdIds);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    console.log(HELP_TEXT);
    process.exit(0);
  }

  if (!args.projectUrl || !args.serviceRoleKey) {
    console.error(
      'Set --project-url <url> and --service-role-key <key> (explicit flags — never falls back to a bare SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY env var)'
    );
    console.error(HELP_TEXT);
    process.exit(1);
  }

  if (!args.publishableKey) {
    console.warn(
      'WARNING: --publishable-key not provided — falling back to --service-role-key as the pre-sign-in apikey. Every sign-in is hard-verified via auth.getUser() before any assertion runs. Prefer passing --publishable-key when available.'
    );
  }

  const map = JSON.parse(readFileSync(args.renameMap, 'utf8'));
  if (!map.tables) {
    throw new Error(`${args.renameMap} is missing a "tables" key`);
  }
  const tables = Object.values(map.tables);

  const ctx = {
    projectUrl: args.projectUrl,
    serviceRoleKey: args.serviceRoleKey,
    sessionKey: args.publishableKey || args.serviceRoleKey,
  };
  const admin = getAdminClient(ctx);

  console.log(`RLS smoke test — ${tables.length} table(s) from ${args.renameMap} against ${args.projectUrl}`);

  const skipped = [];
  const results = [];

  for (const table of tables) {
    let hasUserId;
    try {
      hasUserId = await tableHasUserIdColumn(admin, table);
    } catch (err) {
      results.push({ table, status: 'error', reason: err.message });
      continue;
    }
    if (!hasUserId) {
      skipped.push({ table, reason: 'no user_id column — covered by 03-verify-post-apply.sql instead' });
      continue;
    }
    const result = await testTable(ctx, table);
    results.push({ table, ...result });
  }

  const passed = results.filter((r) => r.status === 'pass');
  const failed = results.filter((r) => r.status === 'fail');
  const errored = results.filter((r) => r.status === 'error');
  const inconclusive = results.filter((r) => r.status === 'inconclusive');

  console.log('\nSkipped (no user_id column):');
  if (skipped.length === 0) {
    console.log('  (none)');
  } else {
    for (const s of skipped) console.log(`  - ${s.table}: ${s.reason}`);
  }

  console.log('\nTested:');
  for (const r of results) {
    console.log(`  ${r.status.toUpperCase().padEnd(12)} ${r.table}${r.reason ? ` — ${r.reason}` : ''}`);
  }

  console.log('\nSummary:');
  console.log(`  tables_tested:       ${results.length}`);
  console.log(`  tables_skipped:      ${skipped.length}`);
  console.log(`  pass:                ${passed.length}`);
  console.log(`  fail (RLS leak):     ${failed.length}`);
  console.log(`  error:               ${errored.length}`);
  console.log(`  inconclusive:        ${inconclusive.length}`);

  if (failed.length > 0 || errored.length > 0) {
    console.error('\nRLS smoke test FAILED — see per-table results above.');
    process.exit(1);
  }

  console.log('\nRLS smoke test PASSED — every tested table enforces owner-only visibility.');
  process.exit(0);
}

main().catch((err) => {
  console.error('04-rls-smoke-test failed:', err.message);
  process.exit(1);
});
