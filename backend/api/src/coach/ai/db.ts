// Data access layer for coach AI bounded module (Phase 29).
// createUserClient: per-request JWT — RLS is_coach_of fires automatically.
// createServiceClient: service key — for cron inserts and fire-and-forget audit writes.
// ARCH-03: coach reads always use createUserClient(jwt), never service client.
import { createClient } from '@supabase/supabase-js';
import { createUserClient as _createUserClient } from '../clients/db.js';
import type { CoachAlert, AiToolAuditRow, CoachConversationRow } from './types.js';

// Re-export createUserClient for tool executors to use directly.
// MUST use JWT client — service key bypasses is_coach_of RLS.
export { createUserClient } from '../clients/db.js';

function createServiceClient() {
  const key = process.env.SUPABASE_SERVICE_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY!;
  return createClient(process.env.SUPABASE_URL!, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

// ----- Alerts ----------------------------------------------------------------

export async function getCoachAlerts(jwt: string, coachId: string): Promise<CoachAlert[]> {
  const db = _createUserClient(jwt);
  const { data, error } = await db
    .from('ziko_coach_alerts')
    .select('id, coach_id, client_id, alert_type, severity, summary, is_read, created_at')
    .eq('coach_id', coachId)
    .eq('is_read', false)
    .order('created_at', { ascending: false })
    .limit(10);
  if (error) throw new Error(error.message);
  return (data ?? []) as CoachAlert[];
}

export async function markAlertRead(jwt: string, alertId: string, coachId: string): Promise<void> {
  const db = _createUserClient(jwt);
  const { error } = await db
    .from('ziko_coach_alerts')
    .update({ is_read: true })
    .eq('id', alertId)
    .eq('coach_id', coachId); // defense-in-depth on top of RLS
  if (error) throw new Error(error.message);
}

export async function markAllAlertsRead(jwt: string, coachId: string): Promise<void> {
  const db = _createUserClient(jwt);
  const { error } = await db
    .from('ziko_coach_alerts')
    .update({ is_read: true })
    .eq('coach_id', coachId)
    .eq('is_read', false);
  if (error) throw new Error(error.message);
}

export async function insertAlerts(
  alerts: Array<{
    coach_id: string;
    client_id: string;
    alert_type: 'missed_sessions' | 'sleep_drop' | 'mood_decline' | 'rpe_inflation';
    severity: 'low' | 'medium' | 'high';
    summary: string;
  }>,
): Promise<void> {
  if (alerts.length === 0) return;
  const db = createServiceClient();
  const { error } = await db.from('ziko_coach_alerts').insert(alerts);
  if (error) throw new Error(error.message);
}

// ----- Audit -----------------------------------------------------------------

export function logToolAudit(row: {
  coachId: string;
  toolName: string;
  targetClientId: string | null;
  argsHash: string;
  resultStatus: 'success' | 'error';
  conversationId: string | null;
}): void {
  const db = createServiceClient();
  const payload: Omit<AiToolAuditRow, 'id'> = {
    coach_id: row.coachId,
    tool_name: row.toolName,
    target_client_id: row.targetClientId,
    args_hash: row.argsHash,
    result_status: row.resultStatus,
    conversation_id: row.conversationId,
  };
  // Fire-and-forget — never await; never crash the caller
  Promise.resolve(db.from('ziko_ai_tool_audit').insert(payload)).catch((err: unknown) =>
    console.error('[ToolAudit] insert failed:', err),
  );
}

// ----- Cron ------------------------------------------------------------------

export async function listCoachesForCron(): Promise<{ coachId: string }[]> {
  const db = createServiceClient();
  const { data, error } = await db
    .from('ziko_coach_profiles')
    .select('user_id');
  if (error) throw new Error(error.message);
  return (data ?? []).map((row: any) => ({ coachId: row.user_id as string }));
}

// ----- Conversation history (coach web UI) ------------------------------------
// A coach conversation = ziko_ai_conversations row with user_id = coach and
// plugin_context->>'context' = 'coach'. Optional athlete scope: plugin_context.client_id.
// Every query uses the coach's JWT client (RLS) AND an explicit user_id filter (defense in depth).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

const CONVERSATION_COLUMNS = 'id, user_id, title, plugin_context, created_at, updated_at';
const PAGE_SIZE = 1000;
/** Max conversations considered for the history list / counts. */
export const MAX_COACH_CONVERSATIONS = 500;

/** Active link = not revoked and not expired. */
export async function isClientLinked(jwt: string, coachId: string, clientId: string): Promise<boolean> {
  const db = _createUserClient(jwt);
  const { data, error } = await db
    .from('ziko_coach_client_links')
    .select('id')
    .eq('coach_id', coachId)
    .eq('client_id', clientId)
    .is('revoked_at', null)
    .or('expires_at.is.null,expires_at.gt.' + new Date().toISOString())
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return !!data;
}

export async function createCoachConversation(
  jwt: string,
  coachId: string,
  clientId?: string | null,
): Promise<CoachConversationRow> {
  const db = _createUserClient(jwt);
  const plugin_context: Record<string, unknown> = { context: 'coach' };
  if (clientId) plugin_context.client_id = clientId;
  const { data, error } = await db
    .from('ziko_ai_conversations')
    .insert({ user_id: coachId, plugin_context })
    .select(CONVERSATION_COLUMNS)
    .single();
  if (error || !data) throw new Error(error?.message ?? 'no data returned');
  return data as CoachConversationRow;
}

/** Returns null when the row does not exist, is not the coach's, or is not a coach conversation. */
export async function getCoachConversation(
  jwt: string,
  coachId: string,
  conversationId: string,
): Promise<CoachConversationRow | null> {
  const db = _createUserClient(jwt);
  const { data, error } = await db
    .from('ziko_ai_conversations')
    .select(CONVERSATION_COLUMNS)
    .eq('id', conversationId)
    .eq('user_id', coachId)
    .eq('plugin_context->>context', 'coach')
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as CoachConversationRow | null) ?? null;
}

/** All coach conversations of this coach, most recently active first. */
export async function listCoachConversationRows(jwt: string, coachId: string): Promise<CoachConversationRow[]> {
  const db = _createUserClient(jwt);
  const { data, error } = await db
    .from('ziko_ai_conversations')
    .select(CONVERSATION_COLUMNS)
    .eq('user_id', coachId)
    .eq('plugin_context->>context', 'coach')
    .order('updated_at', { ascending: false })
    .range(0, MAX_COACH_CONVERSATIONS - 1);
  if (error) throw new Error(error.message);
  return (data ?? []) as CoachConversationRow[];
}

async function fetchAllPages<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  return out;
}

/**
 * Message count + first user message per conversation, in two grouped queries
 * (no N+1). The caller must only pass ids it already verified as the coach's.
 */
export async function getConversationStats(
  jwt: string,
  conversationIds: string[],
): Promise<Map<string, { count: number; firstUserMessage: string }>> {
  const stats = new Map<string, { count: number; firstUserMessage: string }>();
  if (conversationIds.length === 0) return stats;
  const db = _createUserClient(jwt);

  const idRows = await fetchAllPages<{ conversation_id: string }>((from, to) =>
    db
      .from('ziko_ai_messages')
      .select('conversation_id')
      .in('conversation_id', conversationIds)
      .in('role', ['user', 'assistant'])
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to),
  );
  for (const r of idRows) {
    const s = stats.get(r.conversation_id) ?? { count: 0, firstUserMessage: '' };
    s.count += 1;
    stats.set(r.conversation_id, s);
  }

  const userRows = await fetchAllPages<{ conversation_id: string; content: string }>((from, to) =>
    db
      .from('ziko_ai_messages')
      .select('conversation_id, content')
      .in('conversation_id', conversationIds)
      .eq('role', 'user')
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to),
  );
  for (const r of userRows) {
    const s = stats.get(r.conversation_id);
    if (s && !s.firstUserMessage) s.firstUserMessage = r.content ?? '';
  }
  return stats;
}

/** Athlete display names. Service client: JWT RLS blocks cross-user profile reads (same as context.ts). */
export async function getClientNames(clientIds: string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const ids = [...new Set(clientIds)];
  if (ids.length === 0) return names;
  const { data, error } = await createServiceClient().from('ziko_user_profiles').select('id, name').in('id', ids);
  if (error) throw new Error(error.message);
  for (const p of (data ?? []) as Array<{ id: string; name: string | null }>) {
    if (p.name) names.set(p.id, p.name);
  }
  return names;
}

/** Chronological messages (user before assistant on legacy rows sharing one created_at). */
export async function getConversationMessages(
  jwt: string,
  conversationId: string,
): Promise<Array<{ id: string; role: 'user' | 'assistant'; content: string; created_at: string }>> {
  const db = _createUserClient(jwt);
  const rows = await fetchAllPages<{ id: string; role: string; content: string; created_at: string }>((from, to) =>
    db
      .from('ziko_ai_messages')
      .select('id, role, content, created_at')
      .eq('conversation_id', conversationId)
      .in('role', ['user', 'assistant'])
      .order('created_at', { ascending: true })
      .order('role', { ascending: false })
      .order('id', { ascending: true })
      .range(from, to),
  );
  return rows as Array<{ id: string; role: 'user' | 'assistant'; content: string; created_at: string }>;
}

/** History for the model (role + content only), same deterministic order. */
export async function getConversationHistory(
  jwt: string,
  conversationId: string,
): Promise<Array<{ role: 'user' | 'assistant'; content: string }>> {
  const msgs = await getConversationMessages(jwt, conversationId);
  return msgs.map((m) => ({ role: m.role, content: m.content }));
}

export async function setCoachConversationTitle(
  jwt: string,
  coachId: string,
  conversationId: string,
  title: string,
): Promise<CoachConversationRow | null> {
  const db = _createUserClient(jwt);
  const { data, error } = await db
    .from('ziko_ai_conversations')
    // Title only: renaming must not bump updated_at (the DB trigger skips title changes).
    .update({ title: title.slice(0, 100) })
    .eq('id', conversationId)
    .eq('user_id', coachId)
    .eq('plugin_context->>context', 'coach')
    .select(CONVERSATION_COLUMNS)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as CoachConversationRow | null) ?? null;
}

/** Deletes messages first (does not rely on ON DELETE CASCADE), then the conversation. */
export async function deleteCoachConversation(
  jwt: string,
  coachId: string,
  conversationId: string,
): Promise<boolean> {
  // Ownership gate before touching any message row.
  if (!(await getCoachConversation(jwt, coachId, conversationId))) return false;
  const db = _createUserClient(jwt);
  const { error: msgErr } = await db.from('ziko_ai_messages').delete().eq('conversation_id', conversationId);
  if (msgErr) throw new Error(msgErr.message);
  const { data, error } = await db
    .from('ziko_ai_conversations')
    .delete()
    .eq('id', conversationId)
    .eq('user_id', coachId)
    .eq('plugin_context->>context', 'coach')
    .select('id');
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}

// ----- Client display names (tool results) ----------------------------------
// Names live in ziko_user_profiles, unreadable with the coach JWT (RLS). Callers MUST have
// verified the active coach/client link for every id they pass in.
export async function fetchClientNames(clientIds: string[]): Promise<Record<string, string>> {
  const ids = [...new Set(clientIds)];
  if (ids.length === 0) return {};
  try {
    const svc = createServiceClient();
    const { data } = await svc.from('ziko_user_profiles').select('id, name').in('id', ids);
    return Object.fromEntries((data ?? []).map((p: any) => [p.id as string, (p.name ?? 'Client inconnu') as string]));
  } catch (err) {
    console.error('[fetchClientNames] failed:', err);
    return {};
  }
}
