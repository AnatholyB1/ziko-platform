// Coach AI program tools: list_programs, get_program, update_program.
// Coach-only (never register in tools/registry.ts). Every executor uses the per-request JWT client
// (RLS) AND re-checks ownership / active coach-client link in code (defense in depth).
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ProgramWeekSchema } from '@ziko/coach-sdk';
import { createUserClient } from '../clients/db.js';
import { getProgram, searchExercises } from '../programs/db.js';
import { logToolAudit, fetchClientNames } from './db.js';
import { OperationsSchema, OpError, applyOperations, normalizeGeneratedWeeks, type Change } from './program-ops.js';
import type { AITool } from './tools.js';

type Params = Record<string, unknown>;

/** Error whose message is safe to show to the model. */
class ToolError extends Error {}

const NOT_ACCESSIBLE = 'Program not found or not accessible';
const MAX_LIST = 50;

const hashArgs = (input: Params) => createHash('sha256').update(JSON.stringify(input)).digest('hex');

// ─── Schemas (JSON schema passed to the model) ────────────────────────────────

const exerciseFields = {
  exercise_name: { type: 'string', description: "Nom de l'exercice (max 100)" },
  exercise_id: { type: 'string', description: 'UUID catalogue (optionnel ; résolu par nom exact sinon)' },
  sets: { type: 'integer', description: 'Séries (1-20)' },
  reps: { type: 'integer', description: 'Répétitions (1-100) ou null' },
  duration_seconds: { type: 'integer', description: 'Durée en secondes ou null' },
  target_rpe: { type: 'number', description: 'RPE cible 1-10 ou null' },
  target_rir: { type: 'integer', description: 'RIR cible 0-5 ou null' },
  rest_seconds: { type: 'integer', description: 'Repos en secondes (0-600) ou null' },
  notes: { type: 'string', description: 'Notes (max 300) ou null' },
} as const;

const { exercise_name: _n, exercise_id: _i, ...changeFields } = exerciseFields;

export const programToolSchemas: AITool[] = [
  {
    name: 'list_programs',
    description:
      "Liste les programmes d'entraînement du coach (modèles et programmes assignés) et, en lecture seule, les modèles de la bibliothèque. Retourne id, nom, objectif, nombre de semaines, nombre total de séances, is_template, client_id/client_name, read_only. Utiliser avant get_program ou update_program pour trouver l'id.",
    parameters: {
      type: 'object',
      properties: {
        client_id: { type: 'string', description: "UUID d'un athlète lié : ne liste que les programmes assignés à cet athlète" },
        scope: { type: 'string', description: 'templates | assigned | all (défaut all)', enum: ['templates', 'assigned', 'all'] },
        query: { type: 'string', description: 'Filtre sur le nom du programme' },
      },
      required: [],
    },
  },
  {
    name: 'get_program',
    description:
      "Lit le contenu complet d'un programme (semaines, séances, exercices avec leur index). Les champs null sont omis des exercices. Accessible si le programme appartient au coach ou est assigné à un athlète lié ; les modèles de la bibliothèque sont en lecture seule (read_only).",
    parameters: {
      type: 'object',
      properties: { program_id: { type: 'string', description: 'UUID du programme' } },
      required: ['program_id'],
    },
  },
  {
    name: 'update_program',
    description:
      "Modifie un programme du coach (nom, description, objectif, contenu via des opérations ordonnées). SANS confirm=true, ne modifie RIEN et renvoie un aperçu (status 'preview'). N'appeler avec confirm=true qu'après l'accord explicite du coach sur l'aperçu. Opérations : update_exercise, add_exercise, remove_exercise, replace_exercise, add_session, remove_session, rename_session, move_session. Cibler par week_number ou all_weeks=true ; séance par session_id ou session_name ; exercice par exercise_index (0-based, voir get_program) ou exercise_name. Max 50 opérations. Impossible de supprimer le programme lui-même ni de modifier les modèles de la bibliothèque.",
    parameters: {
      type: 'object',
      properties: {
        program_id: { type: 'string', description: 'UUID du programme' },
        name: { type: 'string', description: 'Nouveau nom (max 100)' },
        description: { type: 'string', description: 'Nouvelle description (max 1000)' },
        goal: { type: 'string', description: 'Nouvel objectif (max 100)' },
        confirm: { type: 'boolean', description: "false/absent = aperçu sans écriture ; true = applique (uniquement après accord du coach)", default: false },
        operations: {
          type: 'array',
          description: 'Opérations appliquées dans l’ordre',
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              type: {
                type: 'string',
                enum: ['update_exercise', 'add_exercise', 'remove_exercise', 'replace_exercise', 'add_session', 'remove_session', 'rename_session', 'move_session'],
              },
              week_number: { type: 'integer', description: 'Semaine ciblée (1-based)' },
              all_weeks: { type: 'boolean', description: 'Répéter sur toutes les semaines' },
              session_id: { type: 'string', description: 'UUID de la séance' },
              session_name: { type: 'string', description: 'Nom de la séance (alternative à session_id)' },
              exercise_index: { type: 'integer', description: "Index 0-based de l'exercice dans la séance" },
              exercise_name: { type: 'string', description: "Nom de l'exercice (alternative à exercise_index)" },
              position: { type: 'integer', description: "add_exercise : position 0-based (défaut : fin)" },
              changes: { type: 'object', description: 'update_exercise : champs à changer', properties: changeFields },
              exercise: { type: 'object', description: 'add_exercise / replace_exercise : nouvel exercice', properties: exerciseFields, required: ['exercise_name'] },
              session: {
                type: 'object',
                description: 'add_session : nouvelle séance',
                properties: {
                  session_name: { type: 'string' },
                  day_of_week: { type: 'integer', description: '1 (lundi) à 7 (dimanche)' },
                  exercises: { type: 'array', items: { type: 'object', properties: exerciseFields, required: ['exercise_name'] } },
                },
                required: ['session_name', 'day_of_week'],
              },
              new_name: { type: 'string', description: 'rename_session : nouveau nom' },
              day_of_week: { type: 'integer', description: 'move_session : nouveau jour 1-7' },
            },
            required: ['type'],
          },
        },
      },
      required: ['program_id'],
    },
  },
];

// ─── Shared helpers ───────────────────────────────────────────────────────────

const idSchema = z.string().uuid();

async function hasActiveLink(db: any, coachId: string, clientId: string): Promise<boolean> {
  const { data, error } = await db
    .from('ziko_coach_client_links')
    .select('id')
    .eq('coach_id', coachId)
    .eq('client_id', clientId)
    .is('revoked_at', null)
    .or('expires_at.is.null,expires_at.gt.' + new Date().toISOString())
    .limit(1)
    .maybeSingle();
  if (error) throw new ToolError('Vérification du lien athlète impossible.');
  return !!data;
}

async function activeClientIds(db: any, coachId: string): Promise<Set<string>> {
  const { data, error } = await db
    .from('ziko_coach_client_links')
    .select('client_id')
    .eq('coach_id', coachId)
    .is('revoked_at', null)
    .or('expires_at.is.null,expires_at.gt.' + new Date().toISOString());
  if (error) throw new ToolError('Lecture des athlètes impossible.');
  return new Set((data ?? []).map((l: any) => l.client_id as string));
}

const countSessions = (weeks: any): number =>
  Array.isArray(weeks) ? weeks.reduce((n, w) => n + (Array.isArray(w?.sessions) ? w.sessions.length : 0), 0) : 0;

/** Wrap an executor: audit every call, never leak internal error details to the model. */
async function guarded(
  toolName: string,
  input: Params,
  coachId: string,
  fn: (audit: { clientId: string | null }) => Promise<unknown>,
): Promise<unknown> {
  const audit = { clientId: null as string | null };
  const argsHash = hashArgs(input);
  try {
    const out = await fn(audit);
    logToolAudit({ coachId, toolName, targetClientId: audit.clientId, argsHash, resultStatus: 'success', conversationId: null });
    return out;
  } catch (err) {
    logToolAudit({ coachId, toolName, targetClientId: audit.clientId, argsHash, resultStatus: 'error', conversationId: null });
    if (err instanceof ToolError) throw err;
    console.error(`[${toolName}] failed:`, err);
    throw new ToolError('Opération impossible pour le moment.');
  }
}

interface Loaded {
  row: any;
  writable: boolean;
}

/** Load a program the coach may see. Returns null (generic error upstream) otherwise. */
async function loadProgram(jwt: string, db: any, coachId: string, programId: string): Promise<Loaded | null> {
  if (!idSchema.safeParse(programId).success) return null;
  const row = await getProgram(jwt, coachId, programId);
  if (!row) return null;

  const assigned: string | null = row.assigned_to_user_id ?? null;
  if (row.created_by_coach_id === coachId) {
    if (assigned && !(await hasActiveLink(db, coachId, assigned))) return null;
    return { row, writable: true };
  }
  // Library template: read-only
  if (row.created_by_coach_id == null && row.is_template === true) return { row, writable: false };
  // Client's own program, readable only while the athlete is actively linked
  if (assigned && (await hasActiveLink(db, coachId, assigned))) return { row, writable: false };
  return null;
}

/**
 * Read a program's weeks in strict format. Legacy / partially valid data is normalised
 * (deterministic session ids); `weeks` is null when it cannot be recovered.
 */
const WeeksSchema = z.array(ProgramWeekSchema);
function readWeeks(row: any): { weeks: z.infer<typeof WeeksSchema> | null; legacy: boolean } {
  const raw = Array.isArray(row.weeks_data) ? row.weeks_data : row.weeks_data == null ? [] : row.weeks_data;
  const strict = WeeksSchema.safeParse(raw);
  if (strict.success) return { weeks: strict.data, legacy: false };
  const norm = WeeksSchema.safeParse(normalizeGeneratedWeeks(raw, row.id));
  return norm.success ? { weeks: norm.data, legacy: true } : { weeks: null, legacy: true };
}

// ─── list_programs ────────────────────────────────────────────────────────────

const ListSchema = z.object({
  client_id: z.string().uuid().optional(),
  scope: z.enum(['templates', 'assigned', 'all']).optional(),
  query: z.string().max(100).optional(),
});

export async function listProgramsExecutor(input: Params, coachId: string, jwt: string): Promise<unknown> {
  return guarded('list_programs', input, coachId, async (audit) => {
    const parsed = ListSchema.safeParse(input ?? {});
    if (!parsed.success) throw new ToolError('Paramètres invalides pour list_programs.');
    const { client_id, query } = parsed.data;
    const scope = parsed.data.scope ?? 'all';
    const db = createUserClient(jwt);
    const cols = 'id, name, goal, weeks_count, is_template, assigned_to_user_id, created_by_coach_id, updated_at, weeks_data';

    let linked: Set<string> | null = null;
    if (client_id) {
      audit.clientId = client_id;
      if (!(await hasActiveLink(db, coachId, client_id))) throw new ToolError('Client not linked to this coach');
    } else if (scope !== 'templates') {
      linked = await activeClientIds(db, coachId);
    }

    const own = await db
      .from('ziko_workout_programs')
      .select(cols)
      .eq('created_by_coach_id', coachId)
      .order('updated_at', { ascending: false })
      .limit(200);
    if (own.error) throw new Error(own.error.message);

    let rows: Array<{ r: any; read_only: boolean }> = (own.data ?? [])
      .filter((r: any) => {
        if (client_id) return r.assigned_to_user_id === client_id;
        if (scope === 'templates') return r.is_template === true;
        if (scope === 'assigned') return !r.is_template && !!r.assigned_to_user_id;
        return true;
      })
      .filter((r: any) => !r.assigned_to_user_id || (client_id ? true : (linked?.has(r.assigned_to_user_id) ?? true)))
      .map((r: any) => ({ r, read_only: false }));

    if (!client_id && scope !== 'assigned') {
      const lib = await db
        .from('ziko_workout_programs')
        .select(cols)
        .is('created_by_coach_id', null)
        .eq('is_template', true)
        .order('updated_at', { ascending: false })
        .limit(100);
      if (lib.error) throw new Error(lib.error.message);
      rows.push(...(lib.data ?? []).map((r: any) => ({ r, read_only: true })));
    }

    const q = query?.trim().toLowerCase();
    if (q) rows = rows.filter(({ r }) => String(r.name ?? '').toLowerCase().includes(q));

    const truncated = rows.length > MAX_LIST;
    rows = rows.slice(0, MAX_LIST);

    const names = await fetchClientNames(rows.map(({ r }) => r.assigned_to_user_id).filter(Boolean));
    return {
      programs: rows.map(({ r, read_only }) => ({
        id: r.id,
        name: r.name,
        goal: r.goal ?? null,
        weeks_count: r.weeks_count ?? (Array.isArray(r.weeks_data) ? r.weeks_data.length : null),
        sessions_count: countSessions(r.weeks_data),
        is_template: !!r.is_template,
        client_id: r.assigned_to_user_id ?? null,
        client_name: r.assigned_to_user_id ? (names[r.assigned_to_user_id] ?? null) : null,
        updated_at: r.updated_at ?? null,
        ...(read_only ? { read_only: true } : {}),
      })),
      ...(truncated ? { truncated: true } : {}),
    };
  });
}

// ─── get_program ──────────────────────────────────────────────────────────────

const GetSchema = z.object({ program_id: z.string() });

export async function getProgramExecutor(input: Params, coachId: string, jwt: string): Promise<unknown> {
  return guarded('get_program', input, coachId, async (audit) => {
    const parsed = GetSchema.safeParse(input ?? {});
    if (!parsed.success) throw new ToolError(NOT_ACCESSIBLE);
    const db = createUserClient(jwt);
    const loaded = await loadProgram(jwt, db, coachId, parsed.data.program_id);
    if (!loaded) throw new ToolError(NOT_ACCESSIBLE);
    const { row, writable } = loaded;
    audit.clientId = row.assigned_to_user_id ?? null;

    const names = row.assigned_to_user_id ? await fetchClientNames([row.assigned_to_user_id]) : {};
    const read = readWeeks(row);
    const source: any[] = read.weeks ?? (Array.isArray(row.weeks_data) ? row.weeks_data : []);
    const weeks = source.map((w: any) => ({
      week_number: w.week_number,
      sessions: (w.sessions ?? []).map((s: any) => ({
        session_id: s.session_id,
        session_name: s.session_name,
        day_of_week: s.day_of_week,
        exercises: (s.exercises ?? []).map((e: any, index: number) => {
          // Compact: null fields are omitted (absent field = null).
          const out: Record<string, unknown> = { index };
          for (const k of ['exercise_id', 'exercise_name', 'sets', 'reps', 'duration_seconds', 'target_rpe', 'target_rir', 'rest_seconds', 'notes']) {
            if (e[k] !== null && e[k] !== undefined) out[k] = e[k];
          }
          return out;
        }),
      })),
    }));

    return {
      note: 'Champs null omis dans les exercices (absent = null).',
      program: {
        id: row.id,
        name: row.name,
        description: row.description ?? null,
        goal: row.goal ?? null,
        weeks_count: row.weeks_count ?? weeks.length,
        is_template: !!row.is_template,
        client_id: row.assigned_to_user_id ?? null,
        client_name: row.assigned_to_user_id ? (names[row.assigned_to_user_id] ?? null) : null,
        read_only: !writable,
        ...(read.legacy && read.weeks ? { normalized_from_legacy: true } : {}),
        ...(read.legacy && !read.weeks ? { unreadable_format: true } : {}),
        weeks,
      },
    };
  });
}

// ─── update_program ───────────────────────────────────────────────────────────

const UpdateSchema = z.object({
  program_id: z.string(),
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(1000).optional(),
  goal: z.string().max(100).optional(),
  confirm: z.boolean().optional(),
  operations: z.unknown().optional(),
});

function issueSummary(err: z.ZodError): string {
  return err.issues
    .slice(0, 3)
    .map((i) => `${i.path.join('.') || 'valeur'} : ${i.message}`)
    .join(' ; ')
    .slice(0, 300);
}

async function resolveExerciseIds(ops: any[], coachId: string, jwt: string): Promise<(name: string) => string | null> {
  const names = new Set<string>();
  for (const op of ops) {
    const exs = [op.exercise, ...(op.session?.exercises ?? [])].filter(Boolean);
    for (const e of exs) if (!e.exercise_id) names.add(String(e.exercise_name).trim());
  }
  const map = new Map<string, string>();
  for (const name of [...names].slice(0, 20)) {
    try {
      const { exercises } = await searchExercises(jwt, coachId, name);
      const hit = exercises.find((x: any) => x.source === 'global' && String(x.name).trim().toLowerCase() === name.toLowerCase());
      if (hit && idSchema.safeParse(hit.id).success) map.set(name.toLowerCase(), hit.id);
    } catch {
      // best-effort: unresolved names stay exercise_id = null
    }
  }
  return (name) => map.get(name.trim().toLowerCase()) ?? null;
}

export async function updateProgramExecutor(input: Params, coachId: string, jwt: string): Promise<unknown> {
  return guarded('update_program', input, coachId, async (audit) => {
    const parsed = UpdateSchema.safeParse(input ?? {});
    if (!parsed.success) throw new ToolError(`Paramètres invalides : ${issueSummary(parsed.error)}`);
    const { program_id, name, description, goal } = parsed.data;
    const confirm = parsed.data.confirm === true;

    let ops: ReturnType<typeof OperationsSchema.parse> | null = null;
    if (parsed.data.operations !== undefined) {
      const o = OperationsSchema.safeParse(parsed.data.operations);
      if (!o.success) throw new ToolError(`Opérations invalides : ${issueSummary(o.error)}`);
      ops = o.data;
    }
    if (name === undefined && description === undefined && goal === undefined && !ops) {
      throw new ToolError('Aucune modification demandée.');
    }

    const db = createUserClient(jwt);
    const loaded = await loadProgram(jwt, db, coachId, program_id);
    if (!loaded) throw new ToolError(NOT_ACCESSIBLE);
    const { row, writable } = loaded;
    audit.clientId = row.assigned_to_user_id ?? null;
    if (!writable) throw new ToolError('Ce programme est en lecture seule (modèle de la bibliothèque ou programme de l’athlète) : il ne peut pas être modifié.');

    const changes: Change[] = [];
    const warnings: string[] = [];
    const updates: Record<string, unknown> = {};

    for (const [key, label, val] of [
      ['name', 'Nom', name],
      ['description', 'Description', description],
      ['goal', 'Objectif', goal],
    ] as const) {
      if (val !== undefined && val !== (row[key] ?? null)) {
        updates[key] = val;
        changes.push({ type: `set_${key}`, summary: `${label} modifié.`, before: row[key] ?? null, after: val });
      }
    }

    if (ops) {
      const read = readWeeks(row);
      if (!read.weeks) {
        throw new ToolError('Le contenu actuel du programme est dans un ancien format irrécupérable : modification impossible, rien n\'a été modifié.');
      }
      if (read.legacy) {
        warnings.push('Ce programme est dans un ancien format : il sera converti au format actuel lors de l\'écriture (noms, jours et répétitions normalisés).');
      }
      const originalCheck = { data: read.weeks };
      const original = read.weeks;
      const resolve = await resolveExerciseIds(ops, coachId, jwt);
      let result;
      try {
        result = applyOperations(originalCheck.data, ops, resolve);
      } catch (e) {
        if (e instanceof OpError) throw new ToolError(e.message.slice(0, 300));
        throw e;
      }
      const finalCheck = z.array(ProgramWeekSchema).safeParse(result.weeks);
      if (!finalCheck.success) {
        throw new ToolError(`Le résultat serait invalide (${issueSummary(finalCheck.error)}) : rien n'a été modifié.`);
      }
      updates.weeks_data = finalCheck.data;
      if (finalCheck.data.length !== (row.weeks_count ?? original.length) || row.weeks_data == null) updates.weeks_count = finalCheck.data.length;
      changes.push(...result.changes);
      warnings.push(...result.warnings);
    }

    if (changes.length === 0) warnings.push('Aucun changement effectif : le programme est déjà dans cet état.');

    if (!confirm || changes.length === 0) {
      return {
        status: 'preview' as const,
        program_id: row.id,
        name: (updates.name as string | undefined) ?? row.name,
        changes,
        ...(warnings.length ? { warnings } : {}),
      };
    }

    updates.updated_at = new Date().toISOString();
    let q = db
      .from('ziko_workout_programs')
      .update(updates)
      .eq('id', row.id)
      .eq('created_by_coach_id', coachId);
    // Optimistic lock: refuse to overwrite a concurrent edit.
    if (row.updated_at) q = q.eq('updated_at', row.updated_at);
    const { data, error } = await q.select('id').maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new ToolError('Mise à jour refusée : le programme a été modifié entre-temps ou n’est plus accessible. Relisez-le avec get_program.');

    return {
      status: 'applied' as const,
      program_id: row.id,
      name: (updates.name as string | undefined) ?? row.name,
      changes,
      ...(warnings.length ? { warnings } : {}),
    };
  });
}
