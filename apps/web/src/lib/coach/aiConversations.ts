// Contrat API de l'historique des conversations IA Coach (proxy Next `/api/coach/ai/...`).
// Types alignés sur le backend ; aucun type n'est importé de @ziko/coach-sdk (paquet publié).

export interface AIConversation {
  id: string;
  title: string | null;
  client_id: string | null;
  client_name: string | null;
  created_at: string;
  updated_at: string;
  message_count: number;
  excerpt: string;
}

export interface AIConversationCounts {
  all: number;
  general: number;
  by_client: Record<string, number>;
}

export interface AIConversationList {
  conversations: AIConversation[];
  counts: AIConversationCounts;
}

export interface AIConversationHeader {
  id: string;
  title: string | null;
  client_id: string | null;
  client_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface AIStoredMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
}

export interface AIConversationMessages {
  conversation: AIConversationHeader;
  messages: AIStoredMessage[];
}

/** Athlète lié actif, tel que renvoyé par GET /coach/clients. */
export interface CoachAthlete {
  id: string;
  name: string;
}

export class AIApiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, code?: string) {
    super(code ?? `HTTP ${status}`);
    this.status = status;
    this.code = code;
  }
}

const BASE = '/api/coach/ai';

async function readError(res: Response): Promise<AIApiError> {
  let code: string | undefined;
  try {
    const body = await res.json();
    if (body && typeof body.error === 'string') code = body.error;
  } catch {
    // corps vide ou non JSON
  }
  return new AIApiError(res.status, code);
}

export async function fetchConversations(): Promise<AIConversationList> {
  const res = await fetch(`${BASE}/conversations?scope=all`);
  if (!res.ok) throw await readError(res);
  const json = await res.json();
  return {
    conversations: Array.isArray(json?.conversations) ? json.conversations : [],
    counts: {
      all: json?.counts?.all ?? 0,
      general: json?.counts?.general ?? 0,
      by_client: json?.counts?.by_client ?? {},
    },
  };
}

export async function fetchConversationMessages(id: string): Promise<AIConversationMessages> {
  const res = await fetch(`${BASE}/conversations/${encodeURIComponent(id)}/messages`);
  if (!res.ok) throw await readError(res);
  const json = await res.json();
  return { conversation: json.conversation, messages: Array.isArray(json.messages) ? json.messages : [] };
}

export async function renameConversation(id: string, title: string): Promise<AIConversationHeader> {
  const res = await fetch(`${BASE}/conversations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  if (!res.ok) throw await readError(res);
  const json = await res.json();
  return json.conversation;
}

export async function deleteConversation(id: string): Promise<void> {
  const res = await fetch(`${BASE}/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw await readError(res);
}

/** Athlètes liés actifs : GET /coach/clients (liens non révoqués uniquement côté serveur). */
export async function fetchAthletes(): Promise<CoachAthlete[]> {
  const res = await fetch('/api/coach/clients');
  if (!res.ok) throw await readError(res);
  const json = await res.json();
  const rows: Array<{ id: string; name: string | null }> = Array.isArray(json) ? json : (json?.clients ?? []);
  return rows
    .filter((r) => r && typeof r.id === 'string')
    .map((r) => ({ id: r.id, name: (r.name ?? '').trim() || 'Athlète' }));
}
