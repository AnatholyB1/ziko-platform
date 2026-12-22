// Coach AI bounded module — public entry point (Phase 29).
// Exposes: POST /coach/ai/chat/stream, POST /coach/ai/monitor-cron,
//          PATCH /coach/ai/alerts/:id/read, POST /coach/ai/alerts/read-all.
// Mirrors the structure of backend/api/src/routes/ai.ts (exact SSE clone).
import { Hono } from 'hono';
import { stream } from 'hono/streaming';
import { streamText, tool, jsonSchema, stepCountIs } from 'ai';
import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import { render } from '@react-email/components';
import { authMiddleware } from '../../middleware/auth.js';
import { creditCheck, creditDeduct } from '../../middleware/creditGate.js';
import { AGENT_MODEL } from '../../config/models.js';
import { fetchCoachContext } from './context.js';
import { coachToolSchemas, getCoachToolExecutor } from './tools.js';
import {
  getCoachAlerts,
  listCoachesForCron,
  insertAlerts,
  markAlertRead,
  markAllAlertsRead,
  isUuid,
  isClientLinked,
  createCoachConversation,
  getCoachConversation,
  listCoachConversationRows,
  getConversationStats,
  getConversationMessages,
  getConversationHistory,
  getClientNames,
  setCoachConversationTitle,
  deleteCoachConversation,
} from './db.js';
import { appendMessages } from '../../context/conversation.js';
import type {
  CoachContext,
  DashboardContext,
  CoachConversationRow,
  CoachConversationDto,
  CoachConversationListItem,
  CoachConversationCounts,
} from './types.js';
import { WeeklyDigest } from '@ziko/email/templates/WeeklyDigest';
import type { AlertClient } from '@ziko/email/templates/WeeklyDigest';

// ─── Service client for token logging ─────────────────────────────────────────
const supabase = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY!,
  { auth: { autoRefreshToken: false, persistSession: false } },
);

// ─── Token usage logging (fire-and-forget) ────────────────────────────────────
function logTokenUsage(
  userId: string,
  modelId: string,
  totalUsage: { inputTokens: number | undefined; outputTokens: number | undefined },
) {
  Promise.resolve(
    supabase.from('ziko_ai_cost_log').insert({
      user_id: userId,
      model: modelId,
      input_tokens: totalUsage.inputTokens ?? 0,
      output_tokens: totalUsage.outputTokens ?? 0,
    }),
  ).catch((err: unknown) => console.error('[CoachTokenLog] insert failed:', err));
}

// ─── System prompt ─────────────────────────────────────────────────────────────
const COACH_BASE_SYSTEM = `You are Ziko IA Coach, an expert AI assistant for fitness coaches.

## Role
You are the coach's intelligent partner. Your goal is to help coaches make data-driven decisions for their clients — by analyzing training data, generating personalized programs, and detecting early warning signs.

## Behaviour
- When a coach asks about a client, always call analyze_client first to get real data before answering.
- When generating a workout program, always call generate_coaching_program to create and assign it.
- When asked to check on all clients, call monitor_client_alerts to run detection across all linked clients.
- Pour parler des programmes existants, appelle d'abord list_programs puis get_program : ne devine jamais leur contenu.
- Pour modifier un programme, appelle TOUJOURS update_program d'abord SANS confirm (aperçu), présente clairement les changements au coach, puis n'appelle update_program avec confirm: true qu'après son accord explicite dans la conversation. Ne prétends jamais avoir modifié un programme si le statut renvoyé n'est pas "applied".
- Les modèles de la bibliothèque sont en lecture seule (read_only) : propose d'en créer une copie plutôt que de les modifier. Tu ne peux pas supprimer un programme.
- L'IA propose, le coach décide : ne fais aucune modification sans validation du coach.
- After executing tools, synthesise results into clear, actionable coaching recommendations.
- Be professional and precise. Use the client IDs listed below — do not invent client IDs.
- Always respond in the same language as the coach (French, English, etc.).

## Important
- Only call tools for clients explicitly listed in your linked clients below.
- analyze_client and generate_coaching_program require a valid client_id from your linked clients.
- monitor_client_alerts runs across all linked clients automatically.`;

interface ScopedClient {
  id: string;
  name: string | null;
  linked: boolean;
}

function buildCoachSystemPrompt(
  ctx: CoachContext,
  dashboardCtx?: DashboardContext,
  scopedClient?: ScopedClient | null,
): string {
  const sections: string[] = [COACH_BASE_SYSTEM];

  if (ctx.profile?.display_name) {
    sections.push(`## Coach Profile\nName: ${ctx.profile.display_name}`);
  }

  if (ctx.clients.length > 0) {
    const clientList = ctx.clients
      .map((c) => `- ${c.name} (id: ${c.id})`)
      .join('\n');
    sections.push(`## Linked Clients\n${clientList}`);
  } else {
    sections.push('## Linked Clients\nNo linked clients yet. Ask the coach to invite clients first.');
  }

  // AI-01 dashboard context injection — appended only when present (D-03/D-04)
  if (dashboardCtx) {
    const metricLines = Object.entries(dashboardCtx.metrics)
      .map(([k, v]) => `- ${k}: ${v}`)
      .join('\n');
    sections.push(
      `## Dashboard Context\nSport actif: ${dashboardCtx.sport_type}\nIndicateurs récents:\n${metricLines}`,
    );
  }

  // Conversation scoped to one athlete: tools default to it.
  if (scopedClient) {
    const label = scopedClient.name ? `${scopedClient.name} (id: ${scopedClient.id})` : `id: ${scopedClient.id}`;
    sections.push(
      scopedClient.linked
        ? `## Athlète de cette conversation\nCette conversation porte sur l'athlète ${label}. Utilise cet athlète par défaut pour les outils (analyze_client, generate_coaching_program, list_programs avec client_id, etc.) sans redemander de quel athlète il s'agit, sauf si le coach en désigne explicitement un autre.`
        : `## Athlète de cette conversation\nCette conversation portait sur l'athlète ${label}, mais il n'est plus lié au coach : n'appelle aucun outil pour cet athlète.`,
    );
  }

  return sections.join('\n\n');
}

// ─── SDK tools factory ─────────────────────────────────────────────────────────
// buildCoachSDKTools is called inside the route handler so jwt is captured in closure.
function buildCoachSDKTools(coachId: string, jwt: string) {
  return Object.fromEntries(
    coachToolSchemas.map((s) => [
      s.name,
      tool({
        description: s.description,
        inputSchema: jsonSchema<Record<string, unknown>>(s.parameters as any),
        execute: async (input) => {
          const executor = getCoachToolExecutor(s.name);
          if (!executor) throw new Error(`No executor for coach tool: ${s.name}`);
          console.log(`[CoachTool] ${s.name} coachId=${coachId}`);
          try {
            return await executor(input as Record<string, unknown>, coachId, jwt);
          } catch (execErr) {
            const msg = execErr instanceof Error ? execErr.message : String(execErr);
            console.error(`[CoachTool Error] ${s.name}: ${msg}`);
            throw execErr;
          }
        },
      }),
    ]),
  );
}

// ─── Weekly digest helpers ────────────────────────────────────────────────────

/** Returns a human-readable week range string, e.g. "19 au 25 mai 2026". */
function getWeekLabel(): string {
  const now = new Date();
  // Monday of this week
  const dayOfWeek = now.getUTCDay(); // 0=Sun, 1=Mon ...
  const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(now);
  monday.setUTCDate(now.getUTCDate() + diffToMon);
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);

  const months = [
    'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
    'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
  ];

  const monDay = monday.getUTCDate();
  const sunDay = sunday.getUTCDate();
  const monMonth = months[monday.getUTCMonth()];
  const sunMonth = months[sunday.getUTCMonth()];
  const year = sunday.getUTCFullYear();

  if (monday.getUTCMonth() === sunday.getUTCMonth()) {
    return `${monDay} au ${sunDay} ${sunMonth} ${year}`;
  }
  return `${monDay} ${monMonth} au ${sunDay} ${sunMonth} ${year}`;
}

/**
 * Sends the weekly digest email for a single coach.
 * Skips silently (no throw) when RESEND_API_KEY is not configured.
 * T-29-17: Monday-only trigger enforced by caller; graceful skip here covers missing key.
 */
async function sendWeeklyDigest(params: {
  coachEmail: string;
  coachName: string;
  alertClients: AlertClient[];
  okClientNames: string[];
  dashboardUrl: string;
  weekLabel: string;
}): Promise<void> {
  const resendKey = process.env.RESEND_API_KEY;
  if (!resendKey) {
    console.log('[WeeklyDigest] RESEND_API_KEY not set — skipping email for', params.coachEmail);
    return;
  }

  const { coachEmail, coachName, alertClients, okClientNames, dashboardUrl, weekLabel } = params;
  const alertCount = alertClients.length;

  const subject =
    alertCount > 0
      ? `Votre résumé hebdomadaire — ${alertCount} clients à surveiller`
      : 'Votre résumé hebdomadaire — Tous vos clients sont au top !';

  // Render React Email template to HTML string (T-29-18: requires jsx:react-jsx in tsconfig)
  const htmlBody = await render(
    WeeklyDigest({ coachName, weekLabel, alertClients, okClientNames, dashboardUrl }),
  );

  const resend = new Resend(resendKey);
  const { error } = await resend.emails.send({
    from: 'Ziko Coach <coach@ziko-app.com>',
    to: coachEmail,
    subject,
    html: htmlBody,
  });

  if (error) {
    console.error('[WeeklyDigest] Resend error for', coachEmail, error);
  } else {
    console.log('[WeeklyDigest] Sent to', coachEmail, '—', subject);
  }
}

// ─── Router ───────────────────────────────────────────────────────────────────

const router = new Hono();

// monitor-cron MUST be defined BEFORE router.use('*', authMiddleware)
// because Vercel cron does not send a user JWT.
router.on(['GET', 'POST'], '/monitor-cron', async (c) => {
  const authHeader = c.req.header('authorization');
  const cronSecret = process.env.CRON_SECRET;
  if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  try {
    const coaches = await listCoachesForCron();
    let totalAlerts = 0;

    // Service-key iteration — no user JWT available in cron context.
    // Queries use service client; alert detection scopes to coach_id + client_id explicitly.
    for (const { coachId } of coaches) {
      try {
        // Cron has no user JWT — use service-key supabase client for all queries.
        // insertAlerts also uses service client internally.
        // Fetch linked clients and coach profile in parallel via service client
        const [{ data: links }, { data: coachProfile }] = await Promise.all([
          supabase
            .from('ziko_coach_client_links')
            .select('client_id')
            .eq('coach_id', coachId)
            .is('revoked_at', null),
          supabase
            .from('ziko_coach_profiles')
            .select('display_name')
            .eq('user_id', coachId)
            .single(),
        ]);
        const coachDisplayName = (coachProfile as any)?.display_name ?? 'Coach';

        const clientIds = (links ?? []).map((l: any) => l.client_id as string);
        const now = new Date();
        const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
        const threeDaysAgo = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
        const tenDaysAgo = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
        const fourteenDaysAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000).toISOString();

        const newAlerts: Parameters<typeof insertAlerts>[0] = [];

        for (const clientId of clientIds) {
          // Missed sessions
          const { data: recentSessions } = await supabase
            .from('ziko_workout_sessions')
            .select('id')
            .eq('user_id', clientId)
            .gte('created_at', sevenDaysAgo)
            .limit(1);

          if (!recentSessions || recentSessions.length === 0) {
            newAlerts.push({
              coach_id: coachId,
              client_id: clientId,
              alert_type: 'missed_sessions',
              severity: 'medium',
              summary: 'Aucune séance enregistrée ces 7 derniers jours. Pensez à relancer votre client.',
            });
          }

          // Sleep drop
          const [recentSleepRes, baselineSleepRes] = await Promise.all([
            supabase.from('ziko_sleep_logs').select('duration_hours').eq('user_id', clientId).gte('date', threeDaysAgo),
            supabase.from('ziko_sleep_logs').select('duration_hours').eq('user_id', clientId).gte('date', tenDaysAgo).lt('date', threeDaysAgo),
          ]);
          const recentSleep = (recentSleepRes.data ?? []).map((r: any) => Number(r.duration_hours));
          const baselineSleep = (baselineSleepRes.data ?? []).map((r: any) => Number(r.duration_hours));
          if (recentSleep.length >= 2 && baselineSleep.length >= 2) {
            const avgRecent = recentSleep.reduce((a: number, b: number) => a + b, 0) / recentSleep.length;
            const avgBaseline = baselineSleep.reduce((a: number, b: number) => a + b, 0) / baselineSleep.length;
            const drop = avgBaseline - avgRecent;
            if (drop > 1.0) {
              newAlerts.push({
                coach_id: coachId,
                client_id: clientId,
                alert_type: 'sleep_drop',
                severity: drop > 2 ? 'high' : 'medium',
                summary: `Sommeil en baisse de ${drop.toFixed(1)} h par rapport à la période précédente.`,
              });
            }
          }

          // Mood decline
          const [recentMoodRes, baselineMoodRes] = await Promise.all([
            supabase.from('ziko_journal_entries').select('mood').eq('user_id', clientId).gte('created_at', sevenDaysAgo),
            supabase.from('ziko_journal_entries').select('mood').eq('user_id', clientId).gte('created_at', fourteenDaysAgo).lt('created_at', sevenDaysAgo),
          ]);
          const recentMood = (recentMoodRes.data ?? []).map((r: any) => Number(r.mood));
          const baselineMood = (baselineMoodRes.data ?? []).map((r: any) => Number(r.mood));
          if (recentMood.length >= 3 && baselineMood.length >= 3) {
            const avgRecentMood = recentMood.reduce((a: number, b: number) => a + b, 0) / recentMood.length;
            const avgBaselineMood = baselineMood.reduce((a: number, b: number) => a + b, 0) / baselineMood.length;
            const moodDrop = avgBaselineMood - avgRecentMood;
            if (moodDrop > 0.5) {
              newAlerts.push({
                coach_id: coachId,
                client_id: clientId,
                alert_type: 'mood_decline',
                severity: moodDrop > 1.5 ? 'high' : 'low',
                summary: `Humeur en baisse de ${moodDrop.toFixed(1)} point(s) sur la dernière semaine.`,
              });
            }
          }
        }

        if (newAlerts.length > 0) {
          await insertAlerts(newAlerts);
          totalAlerts += newAlerts.length;
        }

        // Monday weekly digest path (D-09): check server-side day
        const isMonday = new Date().getUTCDay() === 1;
        if (isMonday) {
          try {
            // Fetch coach email from auth.users via service client
            // T-29-16: email sent only to the coach's own registered email — never to client
            const { data: userRow } = await supabase.auth.admin.getUserById(coachId);
            const coachEmail = userRow?.user?.email;
            if (!coachEmail) {
              console.warn(`[WeeklyDigest] No email found for coach ${coachId} — skipping`);
            } else {
              // Fetch week's alerts for this coach from coach_alerts (created this week)
              const weekStart = new Date();
              weekStart.setUTCDate(weekStart.getUTCDate() - weekStart.getUTCDay() + 1); // Monday
              weekStart.setUTCHours(0, 0, 0, 0);

              const { data: weekAlerts } = await supabase
                .from('ziko_coach_alerts')
                .select('client_id, severity, summary')
                .eq('coach_id', coachId)
                .gte('created_at', weekStart.toISOString());

              // Build alertClients list — map client_id to name if possible
              const alertClientsForEmail: AlertClient[] = [];
              const clientIdToName: Record<string, string> = {};
              for (const link of (links ?? [])) {
                const { data: profile } = await supabase
                  .from('ziko_user_profiles')
                  .select('id, name')
                  .eq('id', (link as any).client_id)
                  .single();
                if (profile) {
                  clientIdToName[(link as any).client_id] = (profile as any).name ?? (link as any).client_id;
                }
              }

              for (const alert of (weekAlerts ?? [])) {
                const a = alert as any;
                alertClientsForEmail.push({
                  name: clientIdToName[a.client_id] ?? a.client_id,
                  severity: a.severity as AlertClient['severity'],
                  summary: a.summary,
                  clientId: a.client_id,
                });
              }

              // Clients with no alerts this week
              const alertedClientIds = new Set(alertClientsForEmail.map((a) => a.clientId));
              const okClientNames = (links ?? [])
                .map((l: any) => l.client_id as string)
                .filter((id: string) => !alertedClientIds.has(id))
                .map((id: string) => clientIdToName[id] ?? id);

              const dashboardUrl = `${process.env.APP_ORIGIN ?? 'https://ziko-app.com'}/fr/coach/dashboard`;

              await sendWeeklyDigest({
                coachEmail,
                coachName: coachDisplayName, // fetched from coach_profiles at cron loop start
                alertClients: alertClientsForEmail,
                okClientNames,
                dashboardUrl,
                weekLabel: getWeekLabel(),
              });
            }
          } catch (digestErr) {
            // Weekly digest failure must not abort the rest of the cron (T-29-17 DoS mitigation)
            console.error(`[WeeklyDigest] error for coach ${coachId}:`, digestErr);
          }
        }

      } catch (coachErr) {
        console.error(`[MonitorCron] error for coach ${coachId}:`, coachErr);
      }
    }

    return c.json({
      success: true,
      coaches_processed: coaches.length,
      alerts_written: totalAlerts,
    });
  } catch (err: any) {
    console.error('[MonitorCron] fatal error:', err);
    return c.json({ error: err.message }, 500);
  }
});

// All routes below require coach JWT
router.use('*', authMiddleware);

// ─── GET /alerts — list unread alerts for this coach ─────────────────────────
router.get('/alerts', async (c) => {
  const { userId: coachId } = c.get('auth');
  const jwt = c.req.header('Authorization')!.slice(7);
  try {
    const alerts = await getCoachAlerts(jwt, coachId);
    return c.json({ alerts });
  } catch (err: any) {
    console.error('[coach/ai] GET /alerts error:', err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ─── PATCH /alerts/:id/read — mark single alert as read ──────────────────────
router.patch('/alerts/:id/read', async (c) => {
  const { userId: coachId } = c.get('auth');
  const jwt = c.req.header('Authorization')!.slice(7);
  const alertId = c.req.param('id');
  try {
    await markAlertRead(jwt, alertId, coachId);
    return c.json({ ok: true });
  } catch (err: any) {
    console.error('[coach/ai] PATCH /alerts/:id/read error:', err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ─── POST /alerts/read-all — mark all alerts as read ─────────────────────────
router.post('/alerts/read-all', async (c) => {
  const { userId: coachId } = c.get('auth');
  const jwt = c.req.header('Authorization')!.slice(7);
  try {
    await markAllAlertsRead(jwt, coachId);
    return c.json({ ok: true });
  } catch (err: any) {
    console.error('[coach/ai] POST /alerts/read-all error:', err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ─── Conversation history helpers ─────────────────────────────────────────────

const MAX_LIST_RESULTS = 200;
const EXCERPT_LENGTH = 120;
const TITLE_MAX = 100;

function clientIdOf(row: CoachConversationRow): string | null {
  const v = row.plugin_context?.client_id;
  return isUuid(v) ? v : null;
}

function toDto(row: CoachConversationRow, names: Map<string, string>): CoachConversationDto {
  const clientId = clientIdOf(row);
  return {
    id: row.id,
    title: row.title,
    client_id: clientId,
    client_name: clientId ? (names.get(clientId) ?? null) : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function makeExcerpt(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, EXCERPT_LENGTH);
}

function internalError(c: any, where: string, err: unknown) {
  console.error(`[coach/ai] ${where} error:`, err instanceof Error ? err.message : err);
  return c.json({ error: 'internal_error' }, 500);
}

// ─── GET /conversations — coach conversation history ─────────────────────────
router.get('/conversations', async (c) => {
  const { userId: coachId } = c.get('auth');
  const jwt = c.req.header('Authorization')!.slice(7);
  const scope = c.req.query('scope') ?? 'all';
  const clientIdParam = c.req.query('client_id');
  if (scope !== 'all' && scope !== 'general' && scope !== 'client') {
    return c.json({ error: 'invalid_scope' }, 400);
  }
  if (scope === 'client' && !isUuid(clientIdParam)) {
    return c.json({ error: 'invalid_client_id' }, 400);
  }
  try {
    const rows = await listCoachConversationRows(jwt, coachId);

    // counts cover ALL coach conversations, independent of the filter
    const counts: CoachConversationCounts = { all: rows.length, general: 0, by_client: {} };
    for (const r of rows) {
      const cid = clientIdOf(r);
      if (cid) counts.by_client[cid] = (counts.by_client[cid] ?? 0) + 1;
      else counts.general += 1;
    }

    const filtered = rows
      .filter((r) => {
        const cid = clientIdOf(r);
        if (scope === 'general') return cid === null;
        if (scope === 'client') return cid === clientIdParam;
        return true;
      })
      .slice(0, MAX_LIST_RESULTS);

    const [stats, names] = await Promise.all([
      getConversationStats(jwt, filtered.map((r) => r.id)),
      getClientNames(filtered.map(clientIdOf).filter((v): v is string => v !== null)),
    ]);

    const conversations: CoachConversationListItem[] = filtered.map((r) => {
      const st = stats.get(r.id);
      return {
        ...toDto(r, names),
        message_count: st?.count ?? 0,
        excerpt: makeExcerpt(st?.firstUserMessage ?? ''),
      };
    });
    return c.json({ conversations, counts });
  } catch (err) {
    return internalError(c, 'GET /conversations', err);
  }
});

// ─── POST /conversations — create an (optionally athlete-scoped) conversation ─
router.post('/conversations', async (c) => {
  const { userId: coachId } = c.get('auth');
  const jwt = c.req.header('Authorization')!.slice(7);
  const body = await c.req.json<{ client_id?: unknown }>().catch(() => ({}) as { client_id?: unknown });
  const clientId = body?.client_id ?? null;
  if (clientId !== null && !isUuid(clientId)) return c.json({ error: 'invalid_client_id' }, 400);
  try {
    if (clientId && !(await isClientLinked(jwt, coachId, clientId))) {
      return c.json({ error: 'client_not_linked' }, 403);
    }
    const row = await createCoachConversation(jwt, coachId, clientId);
    const names = clientId ? await getClientNames([clientId]) : new Map<string, string>();
    return c.json({ conversation: { ...toDto(row, names), message_count: 0 } }, 201);
  } catch (err) {
    return internalError(c, 'POST /conversations', err);
  }
});

// ─── GET /conversations/:id/messages ─────────────────────────────────────────
router.get('/conversations/:id/messages', async (c) => {
  const { userId: coachId } = c.get('auth');
  const jwt = c.req.header('Authorization')!.slice(7);
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'not_found' }, 404);
  try {
    const row = await getCoachConversation(jwt, coachId, id);
    if (!row) return c.json({ error: 'not_found' }, 404);
    const clientId = clientIdOf(row);
    const [messages, names] = await Promise.all([
      getConversationMessages(jwt, id),
      clientId ? getClientNames([clientId]) : Promise.resolve(new Map<string, string>()),
    ]);
    return c.json({ conversation: toDto(row, names), messages });
  } catch (err) {
    return internalError(c, 'GET /conversations/:id/messages', err);
  }
});

// ─── PATCH /conversations/:id — rename ───────────────────────────────────────
router.patch('/conversations/:id', async (c) => {
  const { userId: coachId } = c.get('auth');
  const jwt = c.req.header('Authorization')!.slice(7);
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'not_found' }, 404);
  const body = await c.req.json<{ title?: unknown }>().catch(() => ({}) as { title?: unknown });
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  if (title.length < 1 || title.length > TITLE_MAX) return c.json({ error: 'invalid_title' }, 400);
  try {
    const row = await setCoachConversationTitle(jwt, coachId, id, title);
    if (!row) return c.json({ error: 'not_found' }, 404);
    const clientId = clientIdOf(row);
    const names = clientId ? await getClientNames([clientId]) : new Map<string, string>();
    return c.json({ conversation: toDto(row, names) });
  } catch (err) {
    return internalError(c, 'PATCH /conversations/:id', err);
  }
});

// ─── DELETE /conversations/:id ───────────────────────────────────────────────
router.delete('/conversations/:id', async (c) => {
  const { userId: coachId } = c.get('auth');
  const jwt = c.req.header('Authorization')!.slice(7);
  const id = c.req.param('id');
  if (!isUuid(id)) return c.json({ error: 'not_found' }, 404);
  try {
    const deleted = await deleteCoachConversation(jwt, coachId, id);
    if (!deleted) return c.json({ error: 'not_found' }, 404);
    return c.body(null, 204);
  } catch (err) {
    return internalError(c, 'DELETE /conversations/:id', err);
  }
});

// ─── POST /chat/stream — SSE streaming coach AI chat ─────────────────────────
router.post(
  '/chat/stream',
  creditCheck('coach_chat'),
  creditDeduct('coach_chat'),
  async (c) => {
    const body = await c.req
      .json<{
        messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
        conversation_id?: string;
        dashboard_context?: DashboardContext;
        client_id?: unknown;
      }>()
      .catch(() => null);
    if (!body) return c.json({ error: 'invalid_body' }, 400);
    const { messages = [], conversation_id: bodyConversationId, dashboard_context, client_id: bodyClientId } = body;

    const auth = c.get('auth');
    const coachId = auth.userId;
    const jwt = c.req.header('Authorization')!.slice(7);
    const conversationId = bodyConversationId ?? c.req.header('X-Conversation-Id') ?? undefined;

    // client_id only matters at creation time (no conversation_id yet)
    let newClientId: string | null = null;
    if (!conversationId && bodyClientId !== undefined && bodyClientId !== null) {
      if (!isUuid(bodyClientId)) return c.json({ error: 'invalid_client_id' }, 400);
      newClientId = bodyClientId;
    }
    if (conversationId && !isUuid(conversationId)) return c.json({ error: 'not_found' }, 404);

    let coachCtx: CoachContext;
    let convoRow: CoachConversationRow;
    let history: Array<{ role: 'user' | 'assistant'; content: string }>;
    try {
      if (newClientId && !(await isClientLinked(jwt, coachId, newClientId))) {
        return c.json({ error: 'client_not_linked' }, 403);
      }
      const [ctx, setup] = await Promise.all([
        fetchCoachContext(coachId, jwt),
        (async () => {
          if (conversationId) {
            const row = await getCoachConversation(jwt, coachId, conversationId);
            if (!row) return null;
            return { row, history: await getConversationHistory(jwt, conversationId) };
          }
          return { row: await createCoachConversation(jwt, coachId, newClientId), history: [] };
        })(),
      ]);
      if (!setup) return c.json({ error: 'not_found' }, 404);
      coachCtx = ctx;
      convoRow = setup.row;
      history = setup.history;
    } catch (err) {
      return internalError(c, 'POST /chat/stream setup', err);
    }

    const scopedId = clientIdOf(convoRow);
    let scopedClient: ScopedClient | null = null;
    if (scopedId) {
      const known = coachCtx.clients.find((cl) => cl.id === scopedId);
      scopedClient = { id: scopedId, name: known?.name ?? null, linked: !!known };
    }
    const systemPrompt = buildCoachSystemPrompt(coachCtx, dashboard_context, scopedClient);

    const allMessages = [
      ...history.map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content })),
      ...messages,
    ];

    const userMsgs = messages.filter((m) => m.role === 'user');
    const lastUserMsg = userMsgs.length > 0 ? userMsgs[userMsgs.length - 1] : undefined;

    // Persist the user message BEFORE the model call so a model/stream failure cannot lose it.
    // `allMessages` was built from the history loaded above, so it is not duplicated.
    if (lastUserMsg) {
      const autoTitle = lastUserMsg.content.trim().slice(0, TITLE_MAX);
      if (!convoRow.title && autoTitle) {
        try {
          await setCoachConversationTitle(jwt, coachId, convoRow.id, autoTitle);
        } catch (err) {
          console.error('[coach/ai] auto-title failed:', err instanceof Error ? err.message : err);
        }
      }
      await appendMessages(convoRow.id, [{ role: 'user', content: lastUserMsg.content }], jwt);
    }

    const result = streamText({
      model: AGENT_MODEL,
      system: systemPrompt,
      messages: allMessages,
      tools: buildCoachSDKTools(coachId, jwt),
      stopWhen: stepCountIs(5),
      onFinish: ({ totalUsage }) => {
        logTokenUsage(coachId, 'claude-sonnet-4-6', totalUsage);
      },
    });

    // SSE headers MUST be set BEFORE stream() call (Pitfall 3)
    c.header('Content-Type', 'text/event-stream');
    c.header('Cache-Control', 'no-cache');
    c.header('Connection', 'keep-alive');

    return stream(c, async (s) => {
      const chunks: string[] = [];
      try {
        // Send conversation_id first so client can resume
        await s.write(
          `data: ${JSON.stringify({ type: 'meta', conversation_id: convoRow.id })}\n\n`,
        );

        for await (const part of result.fullStream) {
          if (part.type === 'tool-error') {
            const err = (part as any).error;
            const msg = err instanceof Error ? err.message : JSON.stringify(err) ?? String(err);
            console.error(`[CoachTool Error] ${(part as any).toolName}: ${msg}`);
          }
          if (part.type === 'text-delta') {
            const text = (part as any).textDelta ?? (part as any).text ?? '';
            if (text && !text.includes('<invoke') && !text.includes('</invoke>') && !text.includes('<parameter')) {
              chunks.push(text);
              await s.write(`data: ${JSON.stringify({ type: 'chunk', content: text })}\n\n`);
            }
          }
        }

        await s.write('data: [DONE]\n\n');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Stream error';
        console.error('[CoachAI Stream Error]', err);
        await s.write(`data: ${JSON.stringify({ type: 'error', error: msg })}\n\n`);
        await s.write('data: [DONE]\n\n');
      }

      // Persist the assistant reply (whatever was produced, even if the stream failed midway).
      // MUST be awaited: the serverless function is frozen once the stream callback returns.
      const fullResponse = chunks.join('');
      if (fullResponse) {
        await appendMessages(convoRow.id, [{ role: 'assistant', content: fullResponse }], jwt);
      }
    });
  },
);

export { router as coachAiRouter };
