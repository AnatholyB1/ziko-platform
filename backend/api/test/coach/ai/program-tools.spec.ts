/**
 * Coach AI program tools: list_programs / get_program / update_program + generate_coaching_program normalisation.
 * In-memory Supabase fake (no RLS): isolation tests prove the code filters by coach / active link itself.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FakeDb } from '../../helpers/fakeSupabase.js';

const h = vi.hoisted(() => ({
  db: null as any,
  updates: [] as Array<{ table: string; payload: any }>,
  audit: [] as any[],
  generated: '' as string,
  exerciseHits: [] as any[],
  beforeUpdate: null as null | (() => void),
}));

function wrapped() {
  return {
    from: (t: string) => {
      const q = h.db.from(t);
      const orig = q.update.bind(q);
      q.update = (p: any) => {
        h.beforeUpdate?.();
        h.updates.push({ table: t, payload: p });
        return orig(p);
      };
      return q;
    },
  };
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => wrapped() }));
vi.mock('../../../src/coach/clients/db.js', () => ({ createUserClient: () => wrapped() }));
vi.mock('../../../src/coach/ai/db.js', () => ({
  logToolAudit: (r: any) => h.audit.push(r),
  insertAlerts: async () => {},
  fetchClientNames: async (ids: string[]) => Object.fromEntries(ids.map((i) => [i, `Name-${i.slice(0, 4)}`])),
}));
vi.mock('../../../src/coach/programs/db.js', async (orig) => ({
  ...(await orig<any>()),
  searchExercises: async () => ({ exercises: h.exerciseHits }),
}));
vi.mock('ai', () => ({ generateText: async () => ({ text: h.generated }), tool: (x: any) => x, jsonSchema: (x: any) => x }));
vi.mock('../../../src/config/models.js', () => ({ AGENT_MODEL: 'test-model' }));

import { getCoachToolExecutor, coachToolSchemas } from '../../../src/coach/ai/tools.js';

const COACH = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const C1 = '33333333-3333-4333-8333-333333333333'; // linked
const C2 = '44444444-4444-4444-8444-444444444444'; // revoked
const P_OWN_TPL = 'aaaaaaaa-0000-4000-8000-000000000001';
const P_ASSIGNED = 'aaaaaaaa-0000-4000-8000-000000000002';
const P_OTHER = 'aaaaaaaa-0000-4000-8000-000000000003';
const P_LIB = 'aaaaaaaa-0000-4000-8000-000000000004';
const P_REVOKED = 'aaaaaaaa-0000-4000-8000-000000000005';
const P_LEGACY = 'aaaaaaaa-0000-4000-8000-000000000006';
const P_OLDFMT = 'aaaaaaaa-0000-4000-8000-000000000007';
const P_BROKEN = 'aaaaaaaa-0000-4000-8000-000000000008';
const S1 = 'bbbbbbbb-0000-4000-8000-000000000001';
const S2 = 'bbbbbbbb-0000-4000-8000-000000000002';
const S3 = 'bbbbbbbb-0000-4000-8000-000000000003';
const SQUAT_ID = 'cccccccc-0000-4000-8000-000000000001';

const ex = (name: string, over: any = {}) => ({
  exercise_id: null, exercise_name: name, sets: 3, reps: 10, duration_seconds: null,
  target_rpe: null, target_rir: null, rest_seconds: 90, notes: null, ...over,
});
const weeks = () => [
  {
    week_number: 1,
    sessions: [
      { session_id: S1, session_name: 'Push', day_of_week: 1, exercises: [ex('Bench Press'), ex('Dips', { reps: null, duration_seconds: 30 })] },
      { session_id: S2, session_name: 'Pull', day_of_week: 3, exercises: [ex('Row')] },
    ],
  },
  {
    week_number: 2,
    sessions: [{ session_id: S3, session_name: 'Push', day_of_week: 1, exercises: [ex('Bench Press')] }],
  },
];

const T0 = '2026-01-01T10:00:00.000Z';
function prog(over: any) {
  return { name: 'P', description: null, goal: 'strength', weeks_count: 2, folder_id: null, is_template: true,
    created_by_coach_id: COACH, assigned_to_user_id: null, weeks_data: weeks(), created_at: T0, updated_at: T0, ...over };
}

const run = (name: string, input: any, coach = COACH) => getCoachToolExecutor(name)!(input, coach, 'jwt');
const stored = (id: string) => h.db.tables.ziko_workout_programs.find((r: any) => r.id === id);

beforeEach(() => {
  h.db = new FakeDb();
  h.updates = [];
  h.audit = [];
  h.exerciseHits = [];
  h.beforeUpdate = null;
  h.db.tables.ziko_coach_client_links = [
    { id: 'l1', coach_id: COACH, client_id: C1, revoked_at: null, expires_at: null },
    { id: 'l2', coach_id: COACH, client_id: C2, revoked_at: T0, expires_at: null },
  ];
  h.db.tables.ziko_workout_programs = [
    prog({ id: P_OWN_TPL, name: 'Force 8 semaines' }),
    prog({ id: P_ASSIGNED, name: 'Prog Alice', is_template: false, assigned_to_user_id: C1 }),
    prog({ id: P_OTHER, name: 'Secret', created_by_coach_id: OTHER }),
    prog({ id: P_LIB, name: 'Bibliothèque PPL', created_by_coach_id: null }),
    prog({ id: P_REVOKED, name: 'Prog Bob', is_template: false, assigned_to_user_id: C2 }),
    prog({ id: P_LEGACY, name: 'Legacy', weeks_data: null, weeks_count: null }),
    prog({ id: P_OLDFMT, name: 'Ancien IA muscle gain', is_template: false, assigned_to_user_id: C1, weeks_data: [
      { week_number: 1, sessions: [{ day: 'Monday', name: 'Push', exercises: [
        { name: 'Bench', sets: 3, reps: '8-10', rest_seconds: 90 }, { name: 'Plank', sets: 3, reps: '30s' } ] }] },
    ] }),
    prog({ id: P_BROKEN, name: 'Cassé', weeks_data: [{ week_number: 1, sessions: [{ day: 'Monday', name: 'X', exercises: [{ sets: 3 }] }] }] }),
  ];
  h.db.tables.ziko_program_workouts = [];
  h.db.tables.ziko_program_exercises = [];
});

describe('schemas', () => {
  it('registers the 3 program tools with valid JSON schemas (array/object supported)', () => {
    const names = coachToolSchemas.map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(['list_programs', 'get_program', 'update_program']));
    const up = coachToolSchemas.find((s) => s.name === 'update_program')!;
    expect(up.parameters.properties.operations.type).toBe('array');
    expect(up.parameters.properties.operations.items?.type).toBe('object');
    expect(up.parameters.required).toEqual(['program_id']);
  });
});

describe('list_programs', () => {
  it('lists own templates, assigned (linked) programs and read-only library templates', async () => {
    const r: any = await run('list_programs', {});
    const ids = r.programs.map((p: any) => p.id);
    expect(ids).toEqual(expect.arrayContaining([P_OWN_TPL, P_ASSIGNED, P_LIB, P_LEGACY]));
    expect(ids).not.toContain(P_OTHER); // other coach
    expect(ids).not.toContain(P_REVOKED); // unlinked athlete
    const lib = r.programs.find((p: any) => p.id === P_LIB);
    expect(lib.read_only).toBe(true);
    const a = r.programs.find((p: any) => p.id === P_ASSIGNED);
    expect(a).toMatchObject({ client_id: C1, is_template: false, sessions_count: 3, weeks_count: 2 });
    expect(a.client_name).toMatch(/^Name-/);
  });

  it('filters by scope, query and client_id', async () => {
    const tpl: any = await run('list_programs', { scope: 'templates' });
    expect(tpl.programs.map((p: any) => p.id)).not.toContain(P_ASSIGNED);
    const asg: any = await run('list_programs', { scope: 'assigned' });
    expect(asg.programs.map((p: any) => p.id).sort()).toEqual([P_ASSIGNED, P_OLDFMT].sort());
    const q: any = await run('list_programs', { query: 'force' });
    expect(q.programs.map((p: any) => p.id)).toEqual([P_OWN_TPL]);
    const c: any = await run('list_programs', { client_id: C1 });
    expect(c.programs.map((p: any) => p.id).sort()).toEqual([P_ASSIGNED, P_OLDFMT].sort());
  });

  it('rejects an unlinked client', async () => {
    await expect(run('list_programs', { client_id: C2 })).rejects.toThrow('Client not linked');
    expect(h.audit.at(-1)).toMatchObject({ toolName: 'list_programs', resultStatus: 'error', targetClientId: C2 });
  });

  it('isolates coaches', async () => {
    const r: any = await run('list_programs', {}, OTHER);
    expect(r.programs.map((p: any) => p.id)).toEqual(expect.arrayContaining([P_OTHER, P_LIB]));
    expect(r.programs.map((p: any) => p.id)).not.toContain(P_OWN_TPL);
  });
});

describe('get_program', () => {
  it('returns compact content with exercise indexes and omits nulls', async () => {
    const r: any = await run('get_program', { program_id: P_ASSIGNED });
    expect(r.program).toMatchObject({ id: P_ASSIGNED, client_id: C1, read_only: false, weeks_count: 2 });
    const dips = r.program.weeks[0].sessions[0].exercises[1];
    expect(dips).toEqual({ index: 1, exercise_name: 'Dips', sets: 3, duration_seconds: 30, rest_seconds: 90 });
    expect(h.audit.at(-1)).toMatchObject({ toolName: 'get_program', resultStatus: 'success', targetClientId: C1 });
  });

  it('marks library templates read_only', async () => {
    const r: any = await run('get_program', { program_id: P_LIB });
    expect(r.program.read_only).toBe(true);
  });

  it('rebuilds legacy programs (null weeks_data)', async () => {
    const r: any = await run('get_program', { program_id: P_LEGACY });
    expect(r.program.weeks).toEqual([]);
  });

  it.each([
    ['unknown', 'aaaaaaaa-0000-4000-8000-0000000000ff'],
    ['other coach', P_OTHER],
    ['unlinked athlete', P_REVOKED],
    ['not a uuid', 'nope'],
  ])('generic error for %s', async (_l, id) => {
    await expect(run('get_program', { program_id: id })).rejects.toThrow('Program not found or not accessible');
  });
});

describe('update_program', () => {
  const op = { type: 'update_exercise', week_number: 1, session_name: 'Push', exercise_name: 'Bench Press', changes: { sets: 5, reps: 5 } };

  it('preview (no confirm) never writes', async () => {
    const before = JSON.stringify(stored(P_OWN_TPL));
    const r: any = await run('update_program', { program_id: P_OWN_TPL, name: 'Nouveau', operations: [op] });
    expect(r.status).toBe('preview');
    expect(r.changes.length).toBe(2);
    expect(r.changes.find((c: any) => c.type === 'update_exercise')).toMatchObject({ week_number: 1, session_name: 'Push', exercise_name: 'Bench Press', before: { sets: 3, reps: 10 }, after: { sets: 5, reps: 5 } });
    expect(h.updates).toHaveLength(0);
    expect(JSON.stringify(stored(P_OWN_TPL))).toBe(before);
    await run('update_program', { program_id: P_OWN_TPL, confirm: false, operations: [op] });
    expect(h.updates).toHaveLength(0);
    // truthy-but-not-true must not write either
    await run('update_program', { program_id: P_OWN_TPL, confirm: 'true', operations: [op] }).catch(() => {});
    expect(h.updates).toHaveLength(0);
  });

  it('confirm applies and writes weeks_data + updated_at', async () => {
    const r: any = await run('update_program', { program_id: P_ASSIGNED, confirm: true, name: 'Renommé', operations: [op] });
    expect(r.status).toBe('applied');
    expect(h.updates).toHaveLength(1);
    const row = stored(P_ASSIGNED);
    expect(row.name).toBe('Renommé');
    expect(row.weeks_data[0].sessions[0].exercises[0]).toMatchObject({ sets: 5, reps: 5 });
    expect(row.weeks_data[1].sessions[0].exercises[0].sets).toBe(3); // week 2 untouched
    expect(row.updated_at).not.toBe(T0);
    expect(h.audit.at(-1)).toMatchObject({ toolName: 'update_program', resultStatus: 'success', targetClientId: C1 });
    expect(h.audit.at(-1).argsHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('all_weeks repeats on every week and updates weeks_count on add/remove', async () => {
    await run('update_program', { program_id: P_OWN_TPL, confirm: true, operations: [
      { type: 'update_exercise', all_weeks: true, session_name: 'Push', exercise_index: 0, changes: { rest_seconds: 120 } },
      { type: 'add_session', week_number: 2, session: { session_name: 'Legs', day_of_week: 5, exercises: [{ exercise_name: 'Squat', sets: 4, reps: 6 }] } },
    ] });
    const row = stored(P_OWN_TPL);
    expect(row.weeks_data.map((w: any) => w.sessions[0].exercises[0].rest_seconds)).toEqual([120, 120]);
    expect(row.weeks_data[1].sessions[1]).toMatchObject({ session_name: 'Legs', day_of_week: 5 });
    expect(row.weeks_data[1].sessions[1].session_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(row.weeks_count).toBe(2);
  });

  it('supports add/remove/replace exercise and rename/move/remove session; resolves catalogue id by exact name', async () => {
    h.exerciseHits = [{ id: SQUAT_ID, name: 'Squat', source: 'global' }, { id: 'zz', name: 'Squat', source: 'coach_custom' }];
    await run('update_program', { program_id: P_OWN_TPL, confirm: true, operations: [
      { type: 'add_exercise', week_number: 1, session_id: S1, position: 0, exercise: { exercise_name: 'Squat', sets: 4, reps: 6 } },
      { type: 'remove_exercise', week_number: 1, session_id: S1, exercise_name: 'Dips' },
      { type: 'replace_exercise', week_number: 1, session_id: S2, exercise_index: 0, exercise: { exercise_name: 'Inconnu' } },
      { type: 'rename_session', week_number: 1, session_id: S2, new_name: 'Tirage' },
      { type: 'move_session', week_number: 1, session_id: S2, day_of_week: 6 },
      { type: 'remove_session', week_number: 2, session_id: S3 },
    ] });
    const w = stored(P_OWN_TPL).weeks_data;
    expect(w[0].sessions[0].exercises.map((e: any) => e.exercise_name)).toEqual(['Squat', 'Bench Press']);
    expect(w[0].sessions[0].exercises[0].exercise_id).toBe(SQUAT_ID);
    expect(w[0].sessions[1]).toMatchObject({ session_name: 'Tirage', day_of_week: 6 });
    expect(w[0].sessions[1].exercises[0]).toMatchObject({ exercise_name: 'Inconnu', exercise_id: null });
    expect(w[1].sessions).toEqual([]);
  });

  it('rejects invalid result without writing (schema violation)', async () => {
    const bad = { type: 'update_exercise', week_number: 1, session_name: 'Push', exercise_index: 0, changes: { sets: 99 } };
    await expect(run('update_program', { program_id: P_OWN_TPL, confirm: true, operations: [bad] })).rejects.toThrow(/Opérations invalides/);
    // unknown fields are refused too (strict)
    await expect(run('update_program', { program_id: P_OWN_TPL, confirm: true, operations: [{ ...op, changes: { sets: 4, hack: 1 } }] })).rejects.toThrow(/Opérations invalides/);
    // unresolvable target
    await expect(run('update_program', { program_id: P_OWN_TPL, confirm: true, operations: [{ ...op, exercise_name: 'Nope' }] })).rejects.toThrow(/introuvable/);
    // too many operations
    await expect(run('update_program', { program_id: P_OWN_TPL, confirm: true, operations: Array(51).fill(op) })).rejects.toThrow(/Opérations invalides/);
    expect(h.updates).toHaveLength(0);
    expect(h.audit.at(-1).resultStatus).toBe('error');
  });

  it('a failing later operation aborts the whole batch', async () => {
    await expect(run('update_program', { program_id: P_OWN_TPL, confirm: true, operations: [op, { ...op, session_name: 'Nope' }] })).rejects.toThrow(/Opération 2/);
    expect(h.updates).toHaveLength(0);
    expect(stored(P_OWN_TPL).weeks_data[0].sessions[0].exercises[0].sets).toBe(3);
  });

  it('refuses library templates, other coaches, unknown ids and unlinked athletes', async () => {
    await expect(run('update_program', { program_id: P_LIB, confirm: true, name: 'x' })).rejects.toThrow(/lecture seule/);
    await expect(run('update_program', { program_id: P_OTHER, confirm: true, name: 'x' })).rejects.toThrow('Program not found or not accessible');
    await expect(run('update_program', { program_id: P_REVOKED, confirm: true, name: 'x' })).rejects.toThrow('Program not found or not accessible');
    await expect(run('update_program', { program_id: 'aaaaaaaa-0000-4000-8000-0000000000ff', confirm: true, name: 'x' })).rejects.toThrow('Program not found or not accessible');
    expect(h.updates).toHaveLength(0);
  });

  it('requires at least one change', async () => {
    await expect(run('update_program', { program_id: P_OWN_TPL })).rejects.toThrow(/Aucune modification/);
  });

  it('refuses to overwrite a concurrent edit', async () => {
    h.beforeUpdate = () => { stored(P_OWN_TPL).updated_at = '2026-02-02T00:00:00.000Z'; }; // edited between read and write
    await expect(run('update_program', { program_id: P_OWN_TPL, confirm: true, name: 'A' })).rejects.toThrow(/modifié entre-temps/);
  });

  it('does not leak internal errors', async () => {
    h.db.failures['ziko_workout_programs:update'] = 'duplicate key value violates constraint secret_idx';
    const err = await run('update_program', { program_id: P_OWN_TPL, confirm: true, name: 'B' }).catch((e) => e);
    expect(err.message).toBe('Opération impossible pour le moment.');
  });
});

describe('generate_coaching_program normalisation', () => {
  const gen = (obj: any) => { h.generated = '```json\n' + JSON.stringify(obj) + '\n```'; };
  const input = { client_id: C1, goal: 'strength', days_per_week: 3, duration_weeks: 4 };

  it('converts the model output to a valid ProgramWeek[] and sets user_id', async () => {
    gen({ weeks: [{ week_number: 1, sessions: [
      { day: 'Monday', name: 'Full A', exercises: [{ name: 'Squat', sets: 3, reps: '8-10', rest_seconds: 90 }, { name: 'Plank', sets: 3, reps: 'AMRAP' }] },
      { day: 'Friday', name: 'Full B', exercises: [{ name: 'Deadlift', sets: '4', reps: 5 }] },
    ] }] });
    const r: any = await run('generate_coaching_program', input);
    const row = stored(r.program_id);
    expect(row.user_id).toBe(COACH);
    expect(row.assigned_to_user_id).toBe(C1);
    expect(row.is_template).toBe(false);
    const [a, b] = row.weeks_data[0].sessions;
    expect(a).toMatchObject({ session_name: 'Full A', day_of_week: 1 });
    expect(a.session_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.exercises[0]).toMatchObject({ exercise_name: 'Squat', sets: 3, reps: 8, rest_seconds: 90, exercise_id: null });
    expect(a.exercises[0].notes).toBe('8-10 reps');
    expect(a.exercises[1].reps).toBeNull();
    expect(b).toMatchObject({ day_of_week: 5 });
    expect(b.exercises[0]).toMatchObject({ sets: 4, reps: 5 });
    expect(row.weeks_count).toBe(1);
  });

  it('fails cleanly (nothing written) on unusable output', async () => {
    h.generated = 'not json at all';
    await expect(run('generate_coaching_program', input)).rejects.toThrow(/génération/);
    gen({ weeks: [{ week_number: 1, sessions: [{ day: 'Monday', name: 'X', exercises: [{ name: '', sets: 3 }] }] }] });
    await expect(run('generate_coaching_program', input)).rejects.toThrow(/invalide/);
    gen({ weeks: [] });
    await expect(run('generate_coaching_program', input)).rejects.toThrow(/invalide/);
    expect(h.db.tables.ziko_workout_programs.filter((p: any) => p.name.startsWith('Programme IA'))).toHaveLength(0);
  });

  it('rejects unlinked clients', async () => {
    await expect(run('generate_coaching_program', { ...input, client_id: C2 })).rejects.toThrow('Client not linked');
  });
});

describe('legacy weeks_data', () => {
  const upd = { type: 'update_exercise', week_number: 1, session_name: 'Push', exercise_name: 'Bench', changes: { sets: 5 } };

  it('get_program exposes exercise names and flags normalized_from_legacy', async () => {
    const r: any = await run('get_program', { program_id: P_OLDFMT });
    expect(r.program.normalized_from_legacy).toBe(true);
    const s = r.program.weeks[0].sessions[0];
    expect(s).toMatchObject({ session_name: 'Push', day_of_week: 1 });
    expect(s.exercises[0]).toMatchObject({ index: 0, exercise_name: 'Bench', reps: 8, notes: '8-10 reps' });
    expect(s.exercises[1]).toMatchObject({ exercise_name: 'Plank', duration_seconds: 30 });
    expect(s.exercises[1].reps).toBeUndefined();
    const again: any = await run('get_program', { program_id: P_OLDFMT });
    expect(again.program.weeks[0].sessions[0].session_id).toBe(s.session_id); // stable ids
    expect((await run('get_program', { program_id: P_OWN_TPL }) as any).program.normalized_from_legacy).toBeUndefined();
  });

  it('preview warns and never writes', async () => {
    const r: any = await run('update_program', { program_id: P_OLDFMT, operations: [upd] });
    expect(r.status).toBe('preview');
    expect(r.warnings.join(' ')).toMatch(/ancien format/);
    expect(h.updates).toHaveLength(0);
  });

  it('confirm writes a structure that passes ProgramWeekSchema', async () => {
    const { ProgramWeekSchema } = await import('@ziko/coach-sdk');
    const r: any = await run('update_program', { program_id: P_OLDFMT, confirm: true, operations: [upd] });
    expect(r.status).toBe('applied');
    const w = stored(P_OLDFMT).weeks_data;
    expect(w.every((x: any) => ProgramWeekSchema.safeParse(x).success)).toBe(true);
    expect(w[0].sessions[0].exercises[0]).toMatchObject({ exercise_name: 'Bench', sets: 5, reps: 8 });
  });

  it('unrecoverable legacy: error, no write; read flags unreadable', async () => {
    await expect(run('update_program', { program_id: P_BROKEN, confirm: true, operations: [upd] })).rejects.toThrow(/irrécupérable/);
    expect(h.updates).toHaveLength(0);
    const r: any = await run('get_program', { program_id: P_BROKEN });
    expect(r.program.unreadable_format).toBe(true);
  });
});
