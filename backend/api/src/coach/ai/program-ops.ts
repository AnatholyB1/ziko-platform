// Pure (no I/O) program editing logic for the coach AI `update_program` tool.
// Applies structured operations to a ProgramWeek[] and reports human-readable changes.
// The result is ALWAYS re-validated by the caller with ProgramWeekSchema before any write.
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ProgramWeek } from '@ziko/coach-sdk';

export const MAX_OPERATIONS = 50;

// Fields the model may change on an exercise (all optional, nullable where the SDK allows it).
const ExerciseChangesSchema = z
  .object({
    sets: z.number().int().min(1).max(20).optional(),
    reps: z.number().int().min(1).max(100).nullable().optional(),
    duration_seconds: z.number().int().min(1).max(7200).nullable().optional(),
    target_rpe: z.number().min(1).max(10).nullable().optional(),
    target_rir: z.number().int().min(0).max(5).nullable().optional(),
    rest_seconds: z.number().int().min(0).max(600).nullable().optional(),
    notes: z.string().max(300).nullable().optional(),
  })
  .strict();

const NewExerciseSchema = z
  .object({
    exercise_name: z.string().min(1).max(100),
    exercise_id: z.string().uuid().nullable().optional(),
    sets: z.number().int().min(1).max(20).optional(),
    reps: z.number().int().min(1).max(100).nullable().optional(),
    duration_seconds: z.number().int().min(1).max(7200).nullable().optional(),
    target_rpe: z.number().min(1).max(10).nullable().optional(),
    target_rir: z.number().int().min(0).max(5).nullable().optional(),
    rest_seconds: z.number().int().min(0).max(600).nullable().optional(),
    notes: z.string().max(300).nullable().optional(),
  })
  .strict();

const target = {
  week_number: z.number().int().min(1).max(104).optional(),
  all_weeks: z.boolean().optional(),
  session_id: z.string().uuid().optional(),
  session_name: z.string().min(1).max(100).optional(),
};
const exerciseTarget = {
  exercise_index: z.number().int().min(0).max(200).optional(),
  exercise_name: z.string().min(1).max(100).optional(),
};

export const OperationSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('update_exercise'), ...target, ...exerciseTarget, changes: ExerciseChangesSchema }).strict(),
  z.object({ type: z.literal('add_exercise'), ...target, position: z.number().int().min(0).max(200).optional(), exercise: NewExerciseSchema }).strict(),
  z.object({ type: z.literal('remove_exercise'), ...target, ...exerciseTarget }).strict(),
  z.object({ type: z.literal('replace_exercise'), ...target, ...exerciseTarget, exercise: NewExerciseSchema }).strict(),
  z.object({
    type: z.literal('add_session'),
    week_number: target.week_number,
    all_weeks: target.all_weeks,
    session: z
      .object({
        session_name: z.string().min(1).max(100),
        day_of_week: z.number().int().min(1).max(7),
        exercises: z.array(NewExerciseSchema).max(30).optional(),
      })
      .strict(),
  }).strict(),
  z.object({ type: z.literal('remove_session'), ...target }).strict(),
  z.object({ type: z.literal('rename_session'), ...target, new_name: z.string().min(1).max(100) }).strict(),
  z.object({ type: z.literal('move_session'), ...target, day_of_week: z.number().int().min(1).max(7) }).strict(),
]);

export type Operation = z.infer<typeof OperationSchema>;
type NewExercise = z.infer<typeof NewExerciseSchema>;

export const OperationsSchema = z.array(OperationSchema).min(1).max(MAX_OPERATIONS);

export interface Change {
  type: string;
  week_number?: number;
  session_name?: string;
  exercise_name?: string;
  summary: string;
  before?: unknown;
  after?: unknown;
}

export class OpError extends Error {}

const DAYS = ['', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const dayLabel = (d: number) => DAYS[d] ?? String(d);

export type ExerciseResolver = (name: string) => string | null;

function toExercise(e: NewExercise, resolve: ExerciseResolver) {
  return {
    exercise_id: e.exercise_id ?? resolve(e.exercise_name),
    exercise_name: e.exercise_name,
    sets: e.sets ?? 3,
    reps: e.reps ?? null,
    duration_seconds: e.duration_seconds ?? null,
    target_rpe: e.target_rpe ?? null,
    target_rir: e.target_rir ?? null,
    rest_seconds: e.rest_seconds ?? null,
    notes: e.notes ?? null,
  };
}

function brief(ex: any) {
  const out: Record<string, unknown> = { exercise_name: ex.exercise_name, sets: ex.sets };
  for (const k of ['reps', 'duration_seconds', 'target_rpe', 'target_rir', 'rest_seconds', 'notes']) {
    if (ex[k] !== null && ex[k] !== undefined) out[k] = ex[k];
  }
  return out;
}

function describeEx(ex: any): string {
  const parts = [`${ex.sets}x${ex.reps ?? (ex.duration_seconds ? `${ex.duration_seconds}s` : '?')}`];
  if (ex.rest_seconds != null) parts.push(`repos ${ex.rest_seconds}s`);
  return `${ex.exercise_name} (${parts.join(', ')})`;
}

function targetWeeks(op: { week_number?: number; all_weeks?: boolean }, weeks: ProgramWeek[]): ProgramWeek[] {
  if (op.all_weeks) return weeks;
  if (op.week_number === undefined) throw new OpError('Précisez week_number ou all_weeks pour cette opération.');
  const w = weeks.find((x) => x.week_number === op.week_number);
  if (!w) throw new OpError(`Semaine ${op.week_number} introuvable.`);
  return [w];
}

function findSession(week: ProgramWeek, op: { session_id?: string; session_name?: string }, nameHint?: string) {
  if (op.session_id && !nameHint) {
    const s = week.sessions.find((x) => x.session_id === op.session_id);
    return s ?? null;
  }
  const name = (nameHint ?? op.session_name)?.trim().toLowerCase();
  if (!name) throw new OpError('Précisez session_id ou session_name.');
  const matches = week.sessions.filter((x) => x.session_name.trim().toLowerCase() === name);
  if (matches.length > 1) {
    throw new OpError(`Plusieurs séances nommées « ${nameHint ?? op.session_name} » en semaine ${week.week_number} : utilisez session_id.`);
  }
  return matches[0] ?? null;
}

// With all_weeks, a session_id only exists in one week: resolve its name and match by name elsewhere.
function nameHintFor(op: any, weeks: ProgramWeek[]): string | undefined {
  if (!op.all_weeks || !op.session_id) return undefined;
  for (const w of weeks) {
    const s = w.sessions.find((x) => x.session_id === op.session_id);
    if (s) return s.session_name;
  }
  throw new OpError('Séance introuvable.');
}

function findExerciseIndex(session: { exercises: any[]; session_name: string }, op: { exercise_index?: number; exercise_name?: string }): number {
  if (op.exercise_index !== undefined) {
    if (op.exercise_index >= session.exercises.length) {
      throw new OpError(`Exercice d'index ${op.exercise_index} introuvable dans « ${session.session_name} ».`);
    }
    return op.exercise_index;
  }
  const name = op.exercise_name?.trim().toLowerCase();
  if (!name) throw new OpError('Précisez exercise_index ou exercise_name.');
  const idxs = session.exercises.map((e, i) => (e.exercise_name.trim().toLowerCase() === name ? i : -1)).filter((i) => i >= 0);
  if (idxs.length === 0) throw new OpError(`Exercice « ${op.exercise_name} » introuvable dans « ${session.session_name} ».`);
  if (idxs.length > 1) throw new OpError(`Plusieurs exercices « ${op.exercise_name} » dans « ${session.session_name} » : utilisez exercise_index.`);
  return idxs[0];
}

/**
 * Apply operations in order on a deep copy. Throws OpError (short French message) on any
 * unresolvable target. Returns the new weeks plus a change list and non-blocking warnings.
 */
export function applyOperations(
  original: ProgramWeek[],
  ops: Operation[],
  resolve: ExerciseResolver = () => null,
): { weeks: ProgramWeek[]; changes: Change[]; warnings: string[] } {
  const weeks: ProgramWeek[] = JSON.parse(JSON.stringify(original));
  const changes: Change[] = [];
  const warnings: string[] = [];

  ops.forEach((op, n) => {
    const label = `Opération ${n + 1} (${op.type})`;
    try {
      const wks = targetWeeks(op, weeks);
      const hint = op.type === 'add_session' ? undefined : nameHintFor(op, weeks);
      let matched = 0;

      for (const week of wks) {
        if (op.type === 'add_session') {
          const exercises = (op.session.exercises ?? []).map((e) => toExercise(e, resolve));
          week.sessions.push({
            session_id: randomUUID(),
            session_name: op.session.session_name,
            day_of_week: op.session.day_of_week,
            exercises,
          });
          matched++;
          changes.push({
            type: op.type,
            week_number: week.week_number,
            session_name: op.session.session_name,
            summary: `Semaine ${week.week_number} : séance « ${op.session.session_name} » ajoutée (${dayLabel(op.session.day_of_week)}, ${exercises.length} exercice(s)).`,
          });
          continue;
        }

        const session = findSession(week, op as any, hint);
        if (!session) {
          if (op.all_weeks) {
            warnings.push(`Semaine ${week.week_number} : séance introuvable, ignorée.`);
            continue;
          }
          throw new OpError(`Séance introuvable en semaine ${week.week_number}.`);
        }
        matched++;
        const base = { type: op.type, week_number: week.week_number, session_name: session.session_name };

        switch (op.type) {
          case 'update_exercise': {
            const i = findExerciseIndex(session, op);
            const ex: any = session.exercises[i];
            const before: Record<string, unknown> = {};
            const after: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(op.changes)) {
              if (v === undefined) continue;
              before[k] = ex[k];
              after[k] = v;
              ex[k] = v;
            }
            if (Object.keys(after).length === 0) throw new OpError('Aucun champ à modifier.');
            changes.push({
              ...base,
              exercise_name: ex.exercise_name,
              summary: `Semaine ${week.week_number}, « ${session.session_name} » : ${ex.exercise_name} modifié (${Object.keys(after).join(', ')}).`,
              before,
              after,
            });
            break;
          }
          case 'add_exercise': {
            const ex = toExercise(op.exercise, resolve);
            const pos = op.position === undefined ? session.exercises.length : Math.min(op.position, session.exercises.length);
            session.exercises.splice(pos, 0, ex);
            changes.push({
              ...base,
              exercise_name: ex.exercise_name,
              summary: `Semaine ${week.week_number}, « ${session.session_name} » : ajout de ${describeEx(ex)} en position ${pos + 1}.`,
              after: brief(ex),
            });
            break;
          }
          case 'remove_exercise': {
            const i = findExerciseIndex(session, op);
            const [ex] = session.exercises.splice(i, 1);
            changes.push({
              ...base,
              exercise_name: ex.exercise_name,
              summary: `Semaine ${week.week_number}, « ${session.session_name} » : ${ex.exercise_name} supprimé.`,
              before: brief(ex),
            });
            break;
          }
          case 'replace_exercise': {
            const i = findExerciseIndex(session, op);
            const old: any = session.exercises[i];
            const ex = toExercise(op.exercise, resolve);
            session.exercises[i] = ex;
            changes.push({
              ...base,
              exercise_name: ex.exercise_name,
              summary: `Semaine ${week.week_number}, « ${session.session_name} » : ${old.exercise_name} remplacé par ${describeEx(ex)}.`,
              before: brief(old),
              after: brief(ex),
            });
            break;
          }
          case 'remove_session': {
            week.sessions.splice(week.sessions.indexOf(session), 1);
            changes.push({ ...base, summary: `Semaine ${week.week_number} : séance « ${session.session_name} » supprimée (${session.exercises.length} exercice(s)).` });
            break;
          }
          case 'rename_session': {
            const old = session.session_name;
            session.session_name = op.new_name;
            changes.push({ ...base, session_name: op.new_name, summary: `Semaine ${week.week_number} : séance « ${old} » renommée « ${op.new_name} ».`, before: old, after: op.new_name });
            break;
          }
          case 'move_session': {
            const old = session.day_of_week;
            session.day_of_week = op.day_of_week;
            changes.push({ ...base, summary: `Semaine ${week.week_number} : « ${session.session_name} » déplacée de ${dayLabel(old)} à ${dayLabel(op.day_of_week)}.`, before: old, after: op.day_of_week });
            break;
          }
        }
      }
      if (matched === 0) throw new OpError('Aucune séance ne correspond.');
    } catch (e) {
      if (e instanceof OpError) throw new OpError(`${label} : ${e.message}`);
      throw e;
    }
  });

  return { weeks, changes, warnings };
}

// ─── generate_coaching_program normalisation ─────────────────────────────────

const DAY_MAP: Record<string, number> = {
  monday: 1, lundi: 1, mon: 1, lun: 1,
  tuesday: 2, mardi: 2, tue: 2, mar: 2,
  wednesday: 3, mercredi: 3, wed: 3, mer: 3,
  thursday: 4, jeudi: 4, thu: 4, jeu: 4,
  friday: 5, vendredi: 5, fri: 5, ven: 5,
  saturday: 6, samedi: 6, sat: 6, sam: 6,
  sunday: 7, dimanche: 7, sun: 7, dim: 7,
};

function toDay(v: unknown, fallback: number): number {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 7) return v;
  if (typeof v === 'string') {
    const n = DAY_MAP[v.trim().toLowerCase()];
    if (n) return n;
    const num = Number(v);
    if (Number.isInteger(num) && num >= 1 && num <= 7) return num;
  }
  return Math.min(Math.max(fallback, 1), 7);
}

function toInt(v: unknown, min: number, max: number): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n);
  return r >= min && r <= max ? r : null;
}

/** Number -> reps. "8-10" -> lower bound + note "8-10 reps". "30s"/"45 sec"/"2min" -> duration_seconds. */
function parseReps(v: unknown): { reps: number | null; duration: number | null; note: string | null } {
  if (typeof v === 'number') return { reps: toInt(v, 1, 100), duration: null, note: null };
  if (typeof v !== 'string' || !v.trim()) return { reps: null, duration: null, note: null };
  const raw = v.trim();
  const dur = raw.match(/^(\d+)\s*(s|sec|secs|seconds?|secondes?|min|mins|minutes?)$/i);
  if (dur) {
    const n = Number(dur[1]) * (/^m/i.test(dur[2]) ? 60 : 1);
    const duration = toInt(n, 1, 100000);
    return { reps: null, duration, note: duration ? null : raw };
  }
  const m = raw.match(/\d+/);
  const reps = m ? toInt(Number(m[0]), 1, 100) : null;
  const isRange = /\d+\s*[-–à]\s*\d+/.test(raw);
  const plain = /^\d+$/.test(raw);
  return { reps, duration: null, note: plain ? null : isRange ? `${raw} reps` : raw };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Deterministic UUID (v4-shaped) from a seed so legacy sessions keep the same id across reads/writes. */
function stableUuid(seed: string): string {
  const h = createHash('sha256').update(seed).digest('hex');
  const v = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${v}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Normalise raw weeks (model output or legacy stored data) to ProgramWeek[] candidates.
 * Accepts both legacy keys (day/name/name) and valid ones (day_of_week/session_name/exercise_name).
 * With `seed` (e.g. the program id) missing session ids are deterministic; otherwise random.
 */
export function normalizeGeneratedWeeks(raw: unknown, seed?: string): unknown[] {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as any)?.weeks) ? (raw as any).weeks : null;
  if (!list) return [];
  return list.map((w: any, wi: number) => {
    const weekNumber = toInt(w?.week_number, 1, 104) ?? wi + 1;
    return {
      week_number: weekNumber,
      sessions: (Array.isArray(w?.sessions) ? w.sessions : []).map((s: any, si: number) => ({
        session_id:
          typeof s?.session_id === 'string' && UUID_RE.test(s.session_id)
            ? s.session_id
            : seed
              ? stableUuid(`${seed}:${weekNumber}:${si}`)
              : randomUUID(),
        session_name: String(s?.session_name ?? s?.name ?? `Séance ${si + 1}`).slice(0, 100),
        day_of_week: toDay(s?.day_of_week ?? s?.day, si + 1),
        exercises: (Array.isArray(s?.exercises) ? s.exercises : []).map((e: any) => {
          const { reps, duration, note } = parseReps(e?.reps);
          const existing = typeof e?.notes === 'string' && e.notes.trim() ? e.notes.trim() : null;
          const notes = [existing, note].filter(Boolean).join(' — ');
          return {
            exercise_id: typeof e?.exercise_id === 'string' && UUID_RE.test(e.exercise_id) ? e.exercise_id : null,
            exercise_name: String(e?.exercise_name ?? e?.name ?? '').slice(0, 100),
            sets: toInt(e?.sets, 1, 20) ?? 3,
            reps,
            duration_seconds: toInt(e?.duration_seconds, 1, 100000) ?? duration,
            target_rpe: typeof e?.target_rpe === 'number' && e.target_rpe >= 1 && e.target_rpe <= 10 ? e.target_rpe : null,
            target_rir: toInt(e?.target_rir, 0, 5),
            rest_seconds: toInt(e?.rest_seconds, 0, 600),
            notes: notes ? notes.slice(0, 300) : null,
          };
        }),
      })),
    };
  });
}
