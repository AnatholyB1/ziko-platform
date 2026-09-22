#!/usr/bin/env node
/**
 * Post-apply verification wrapper — loads rename-map.generated.json (the
 * single source of truth produced by 01-generate-rename-map.mjs), builds the
 * full table/function alternation strings from every key in that map (never
 * a hardcoded illustrative subset), substitutes them into
 * 03-verify-post-apply.sql's "-- QUERY: <name>" blocks, runs all five
 * queries against an explicit target project, and exits non-zero with a
 * per-check summary if any check finds a violation.
 *
 * Usage: node scripts/portfolio-migration/03-run-verify.mjs --project-ref <ref>
 *          [--rename-map <path>] [--sql-file <path>]
 *        node scripts/portfolio-migration/03-run-verify.mjs --help
 *
 * Requires: the Supabase CLI linked/authenticated for the target project
 *   (`supabase link --project-ref <ref>` or an existing linked project) —
 *   same transport as 01-generate-rename-map.mjs. Raw SQL execution via a
 *   bare --project-url/--service-role-key pair is not implemented here: a
 *   service-role key is not a Postgres password and cannot open a direct
 *   `pg` connection, and there is no pre-installed RPC on the target
 *   project for arbitrary SQL — --project-ref (CLI-linked, or the MCP
 *   execute_sql tool when invoked from an agent environment) is the only
 *   supported transport for this script. --project-url/--service-role-key
 *   is the correct pair for 04-rls-smoke-test.js's Supabase JS Admin API
 *   flow instead, never for this raw-SQL script.
 *
 * Never defaults to ziko's project ref — --project-ref is always required
 * and always explicit, per T-2-02 (prevents accidentally verifying the
 * wrong, or production, project).
 *
 * This file issues SELECT/COUNT queries only (03-verify-post-apply.sql
 * contains no DROP/ALTER/CREATE/INSERT/UPDATE/DELETE statement) — it is
 * read-only against the target project by construction. First real
 * execution against a live project happens in Plan 05; this plan only
 * builds and dry-tests (--help / arg validation) this tooling.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));

const DEFAULT_RENAME_MAP = join(__dirname, 'rename-map.generated.json');
const DEFAULT_SQL_FILE = join(__dirname, '03-verify-post-apply.sql');

const HELP_TEXT = `Usage: node scripts/portfolio-migration/03-run-verify.mjs --project-ref <ref> [options]

Runs the post-apply stale-reference/RLS-enabled verification suite
(03-verify-post-apply.sql) against an explicit Supabase project, driven
entirely by rename-map.generated.json.

Required:
  --project-ref <ref>       Target project ref (CLI-linked). Never defaults
                             to ziko's ref — always explicit.

Options:
  --rename-map <path>       Path to rename-map.generated.json
                             (default: ${DEFAULT_RENAME_MAP})
  --sql-file <path>         Path to 03-verify-post-apply.sql
                             (default: ${DEFAULT_SQL_FILE})
  --help                    Print this message and exit 0 without
                             attempting a live connection.
`;

function parseArgs(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    return { help: true };
  }
  const args = {
    help: false,
    projectRef: null,
    renameMap: DEFAULT_RENAME_MAP,
    sqlFile: DEFAULT_SQL_FILE,
  };
  const refIdx = argv.indexOf('--project-ref');
  if (refIdx !== -1 && argv[refIdx + 1]) args.projectRef = argv[refIdx + 1];
  const mapIdx = argv.indexOf('--rename-map');
  if (mapIdx !== -1 && argv[mapIdx + 1]) args.renameMap = argv[mapIdx + 1];
  const sqlIdx = argv.indexOf('--sql-file');
  if (sqlIdx !== -1 && argv[sqlIdx + 1]) args.sqlFile = argv[sqlIdx + 1];
  return args;
}

/**
 * Escapes a name for safe inclusion inside a `\y(...)\y` alternation —
 * every rename-map key is a plain SQL identifier (letters/digits/underscore)
 * so no regex metacharacter should ever appear, but this guards against a
 * future map entry that isn't.
 */
function escapeForAlternation(name) {
  return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Builds a `\y(a|b|c)\y` alternation from a deduplicated name list. */
function buildAlternation(names) {
  const unique = [...new Set(names)];
  if (unique.length === 0) {
    // A never-matching pattern — an empty alternation `\y()\y` is invalid
    // regex syntax, so fall back to a pattern that cannot match any real
    // identifier instead of throwing.
    return '(?!)';
  }
  return `\\y(${unique.map(escapeForAlternation).join('|')})\\y`;
}

/**
 * Splits 03-verify-post-apply.sql into named query blocks, delimited by
 * "-- QUERY: <name>" marker comments — same convention as
 * 01-generate-rename-map.mjs / 01-generate-rename-map.sql.
 */
function parseQueries(sqlText) {
  const markerRe = /^-- QUERY: (\w+)\s*$/gm;
  const markers = [...sqlText.matchAll(markerRe)];
  if (markers.length === 0) {
    throw new Error(`No "-- QUERY: <name>" markers found in the SQL file`);
  }
  const queries = {};
  for (let i = 0; i < markers.length; i++) {
    const name = markers[i][1];
    const start = markers[i].index + markers[i][0].length;
    const end = i + 1 < markers.length ? markers[i + 1].index : sqlText.length;
    queries[name] = sqlText.slice(start, end).trim();
  }
  return queries;
}

const REQUIRED_QUERIES = [
  'stale_policies',
  'stale_functions',
  'stale_triggers',
  'rls_not_enabled',
  'table_count',
];

/**
 * Runs one SQL query live against the given project via the Supabase CLI
 * transport, mirroring 01-generate-rename-map.mjs's runQuery — the query
 * text is written to a short-lived local temp file (never inlined as a raw
 * SQL string on the command line) and always removed in a `finally` block.
 */
async function runQuery(projectRef, sql) {
  const tmpFile = join(__dirname, `.tmp-verify-${randomUUID()}.sql`);
  await writeFile(tmpFile, sql, 'utf8');
  try {
    const { stdout } = await execFileAsync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      ['supabase', 'db', 'query', '--linked', '--project-ref', projectRef, '--file', tmpFile],
      { maxBuffer: 1024 * 1024 * 32, shell: process.platform === 'win32' }
    );
    let parsed;
    try {
      parsed = JSON.parse(stdout);
    } catch (err) {
      throw new Error(
        `Failed to parse "supabase db query" output as JSON: ${err.message}\nRaw stdout:\n${stdout}`
      );
    }
    if (!Array.isArray(parsed.rows)) {
      throw new Error(`Unexpected "supabase db query" output shape (no "rows" array):\n${stdout}`);
    }
    return parsed.rows;
  } finally {
    await unlink(tmpFile).catch(() => {});
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    console.log(HELP_TEXT);
    process.exit(0);
  }

  if (!args.projectRef) {
    console.error('Set --project-ref <ref> (never defaults to ziko\'s project ref)');
    console.error(HELP_TEXT);
    process.exit(1);
  }

  const mapText = await readFile(args.renameMap, 'utf8');
  const map = JSON.parse(mapText);
  if (!map.tables || !map.functions) {
    throw new Error(`${args.renameMap} is missing "tables" or "functions" keys`);
  }

  const tableNames = Object.keys(map.tables);
  // Function map keys are "name(args)" (per this plan's <interfaces> block
  // and 01-generate-rename-map.mjs's key format) — strip the arg-signature
  // suffix to get the bare function name for the prosrc/triggerdef grep.
  const functionNames = Object.keys(map.functions).map((key) => key.slice(0, key.indexOf('(')));

  const tableAlternation = buildAlternation(tableNames);
  const functionAlternation = buildAlternation(functionNames);

  const sqlText = await readFile(args.sqlFile, 'utf8');
  const substituted = sqlText
    .replaceAll('__TABLE_ALTERNATION__', tableAlternation)
    .replaceAll('__FUNCTION_ALTERNATION__', functionAlternation);

  const queries = parseQueries(substituted);
  for (const required of REQUIRED_QUERIES) {
    if (!queries[required]) {
      throw new Error(`Missing "-- QUERY: ${required}" block in ${args.sqlFile}`);
    }
  }

  console.log(`Verifying project ${args.projectRef} against ${tableNames.length} tables / ${functionNames.length} functions from ${args.renameMap}...`);

  const results = {};
  // Sequential, not Promise.all: concurrent `supabase` CLI invocations race
  // on a shared local telemetry.json temp file (same rationale as
  // 01-generate-rename-map.mjs's runQuery loop).
  for (const name of REQUIRED_QUERIES) {
    results[name] = await runQuery(args.projectRef, queries[name]);
  }

  let failed = false;
  const summary = [];

  const staleChecks = ['stale_policies', 'stale_functions', 'stale_triggers', 'rls_not_enabled'];
  for (const name of staleChecks) {
    const rows = results[name];
    const ok = rows.length === 0;
    if (!ok) failed = true;
    summary.push(`  ${ok ? 'PASS' : 'FAIL'} ${name}: ${rows.length} row(s) found (expect 0)`);
  }

  const expectedTableCount = tableNames.length;
  const actualTableCount = Number(results.table_count[0]?.table_count ?? -1);
  const tableCountOk = actualTableCount === expectedTableCount;
  if (!tableCountOk) failed = true;
  summary.push(
    `  ${tableCountOk ? 'PASS' : 'FAIL'} table_count: ${actualTableCount} (expect exactly ${expectedTableCount})`
  );

  console.log('\nVerification summary:');
  console.log(summary.join('\n'));

  if (failed) {
    console.error('\nVerification FAILED — see per-check summary above.');
    console.error(JSON.stringify(results, null, 2));
    process.exit(1);
  }

  console.log('\nVerification PASSED — zero stale references, RLS enabled on every ziko_* table.');
  process.exit(0);
}

main().catch((err) => {
  console.error('03-run-verify failed:', err.message);
  process.exit(1);
});
