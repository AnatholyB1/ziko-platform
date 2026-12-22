/**
 * Coach AI conversation history API + /chat/stream persistence.
 * In-memory Supabase fake; the auth mock reads the bearer token AS the user id, so a request
 * made with "Bearer coach-b" is coach B. The fake has no RLS: isolation proves the code filters.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { FakeDb } from '../../helpers/fakeSupabase.js';

const h = vi.hoisted(() => ({
  db: null as any,
  streamCalls: [] as any[],
  streamImpl: null as null | (() => AsyncGenerator<any>),
  messagesAtModelCall: [] as number[],
  clients: [] as Array<{ id: string; name: string }>,
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => h.db.from(t), auth: { admin: {} } }),
}));
vi.mock('../../../src/coach/clients/db.js', () => ({ createUserClient: () => ({ from: (t: string) => h.db.from(t) }) }));
vi.mock('../../../src/tools/db.js', () => ({ clientForUser: () => ({ from: (t: string) => h.db.from(t) }) }));
vi.mock('../../../src/middleware/auth.js', () => ({
  authMiddleware: async (c: any, next: any) => {
    const hdr = c.req.header('Authorization');
    if (!hdr?.startsWith('Bearer ')) return c.json({ error: 'unauthorized' }, 401);
    c.set('auth', { userId: hdr.slice(7), email: 'x@example.com' });
    await next();
  },
}));
vi.mock('../../../src/middleware/creditGate.js', () => ({
  creditCheck: () => async (_c: any, next: any) => next(),
  creditDeduct: () => async (_c: any, next: any) => next(),
}));
vi.mock('../../../src/coach/ai/context.js', () => ({
  fetchCoachContext: async () => ({ profile: { display_name: 'Coach' }, clients: h.clients }),
}));
vi.mock('../../../src/coach/ai/tools.js', () => ({ coachToolSchemas: [], getCoachToolExecutor: () => undefined }));
vi.mock('ai', () => ({
  tool: (x: any) => x,
  jsonSchema: (x: any) => x,
  stepCountIs: () => () => false,
  streamText: (args: any) => {
    h.streamCalls.push(args);
    h.messagesAtModelCall.push((h.db.tables.ziko_ai_messages ?? []).length);
    return { fullStream: h.streamImpl!() };
  },
}));

import { coachAiRouter } from '../../../src/coach/ai/service.js';

const app = new Hono();
app.route('/coach/ai', coachAiRouter);

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ATH1 = '11111111-1111-4111-8111-111111111111';
const ATH2 = '22222222-2222-4222-8222-222222222222';
const ATH3 = '33333333-3333-4333-8333-333333333333';
const C1 = 'c1111111-1111-4111-8111-111111111111';
const C2 = 'c2222222-2222-4222-8222-222222222222';
const C3 = 'c3333333-3333-4333-8333-333333333333';
const CB = 'cb111111-1111-4111-8111-111111111111';
const CPLAIN = 'cc111111-1111-4111-8111-111111111111';

const call = (method: string, path: string, user: string | null = A, body?: unknown, extra: Record<string, string> = {}) =>
  app.request(`/coach/ai${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(user ? { Authorization: `Bearer ${user}` } : {}),
      ...extra,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

const future = new Date(Date.now() + 86_400_000).toISOString();
const past = new Date(Date.now() - 86_400_000).toISOString();

function seed() {
  h.db = new FakeDb();
  h.streamCalls = [];
  h.messagesAtModelCall = [];
  h.clients = [{ id: ATH1, name: 'Alice Martin' }];
  h.streamImpl = async function* () {
    yield { type: 'text-delta', text: 'Salut ' };
    yield { type: 'text-delta', text: 'coach' };
  };
  h.db.tables = {
    ziko_user_profiles: [
      { id: ATH1, name: 'Alice Martin' },
      { id: ATH2, name: 'Bob Durand' },
    ],
    ziko_coach_client_links: [
      { id: 'l1', coach_id: A, client_id: ATH1, revoked_at: null, expires_at: null },
      { id: 'l2', coach_id: A, client_id: ATH2, revoked_at: past, expires_at: null }, // revoked
      { id: 'l3', coach_id: A, client_id: ATH3, revoked_at: null, expires_at: past }, // expired
      { id: 'l4', coach_id: B, client_id: ATH2, revoked_at: null, expires_at: future }, // other coach's link
    ],
    ziko_ai_conversations: [
      { id: C1, user_id: A, title: 'Bilan Alice', plugin_context: { context: 'coach', client_id: ATH1 }, created_at: '2026-12-01T10:00:00.000Z', updated_at: '2026-12-03T10:00:00.000Z' },
      { id: C2, user_id: A, title: null, plugin_context: { context: 'coach' }, created_at: '2026-12-01T09:00:00.000Z', updated_at: '2026-12-05T10:00:00.000Z' },
      { id: C3, user_id: A, title: 'Autre', plugin_context: { context: 'coach', client_id: ATH1 }, created_at: '2026-12-01T08:00:00.000Z', updated_at: '2026-12-02T10:00:00.000Z' },
      { id: CB, user_id: B, title: 'Secret B', plugin_context: { context: 'coach' }, created_at: '2026-12-01T08:00:00.000Z', updated_at: '2026-12-09T10:00:00.000Z' },
      { id: CPLAIN, user_id: A, title: 'Chat athlete', plugin_context: {}, created_at: '2026-12-01T08:00:00.000Z', updated_at: '2026-12-10T10:00:00.000Z' },
    ],
    ziko_ai_messages: [
      { id: 'm1', conversation_id: C1, role: 'user', content: '  Comment va\n Alice ?  ', created_at: '2026-12-01T10:00:00.000Z' },
      { id: 'm2', conversation_id: C1, role: 'assistant', content: 'Bien', created_at: '2026-12-01T10:00:00.000Z' },
      { id: 'm3', conversation_id: C1, role: 'user', content: 'Merci', created_at: '2026-12-01T10:05:00.000Z' },
      { id: 'm4', conversation_id: C2, role: 'user', content: 'x'.repeat(300), created_at: '2026-12-01T09:00:00.000Z' },
      { id: 'm5', conversation_id: CB, role: 'user', content: 'secret', created_at: '2026-12-01T09:00:00.000Z' },
    ],
  };
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  seed();
});

describe('auth', () => {
  it('401 without a token on every route', async () => {
    expect((await call('GET', '/conversations', null)).status).toBe(401);
    expect((await call('POST', '/conversations', null, {})).status).toBe(401);
    expect((await call('GET', `/conversations/${C1}/messages`, null)).status).toBe(401);
    expect((await call('PATCH', `/conversations/${C1}`, null, { title: 'x' })).status).toBe(401);
    expect((await call('DELETE', `/conversations/${C1}`, null)).status).toBe(401);
  });
});

describe('GET /conversations', () => {
  it('lists the coach conversations sorted by updated_at desc, with stats and counts', async () => {
    const res = await call('GET', '/conversations');
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.conversations.map((c: any) => c.id)).toEqual([C2, C1, C3]);
    expect(json.counts).toEqual({ all: 3, general: 1, by_client: { [ATH1]: 2 } });

    const c1 = json.conversations.find((c: any) => c.id === C1);
    expect(c1).toEqual({
      id: C1,
      title: 'Bilan Alice',
      client_id: ATH1,
      client_name: 'Alice Martin',
      created_at: '2026-12-01T10:00:00.000Z',
      updated_at: '2026-12-03T10:00:00.000Z',
      message_count: 3,
      excerpt: 'Comment va Alice ?',
    });
    const c2 = json.conversations.find((c: any) => c.id === C2);
    expect(c2.title).toBeNull();
    expect(c2.client_id).toBeNull();
    expect(c2.client_name).toBeNull();
    expect(c2.excerpt).toHaveLength(120);
    const c3 = json.conversations.find((c: any) => c.id === C3);
    expect(c3.message_count).toBe(0);
    expect(c3.excerpt).toBe('');
  });

  it('never exposes another coach conversation nor non-coach conversations', async () => {
    const json = await (await call('GET', '/conversations')).json();
    const ids = json.conversations.map((c: any) => c.id);
    expect(ids).not.toContain(CB);
    expect(ids).not.toContain(CPLAIN);
    expect(JSON.stringify(json)).not.toContain('secret');
    const jsonB = await (await call('GET', '/conversations', B)).json();
    expect(jsonB.conversations.map((c: any) => c.id)).toEqual([CB]);
    expect(jsonB.counts).toEqual({ all: 1, general: 1, by_client: {} });
  });

  it('scope=general / scope=client filter the list but counts stay global', async () => {
    const general = await (await call('GET', '/conversations?scope=general')).json();
    expect(general.conversations.map((c: any) => c.id)).toEqual([C2]);
    expect(general.counts.all).toBe(3);

    const client = await (await call('GET', `/conversations?scope=client&client_id=${ATH1}`)).json();
    expect(client.conversations.map((c: any) => c.id)).toEqual([C1, C3]);
    expect(client.counts).toEqual({ all: 3, general: 1, by_client: { [ATH1]: 2 } });
  });

  it('400 on scope=client without a valid client_id, or an unknown scope', async () => {
    expect((await call('GET', '/conversations?scope=client')).status).toBe(400);
    expect((await call('GET', '/conversations?scope=client&client_id=nope')).status).toBe(400);
    expect((await call('GET', '/conversations?scope=weird')).status).toBe(400);
  });

  it('uses grouped queries on messages (no N+1)', async () => {
    const spy = vi.spyOn(h.db, 'from');
    await call('GET', '/conversations');
    const messageCalls = spy.mock.calls.filter(([t]) => t === 'ziko_ai_messages').length;
    expect(messageCalls).toBe(2);
  });
});

describe('GET /conversations/:id/messages', () => {
  it('returns the conversation and messages in chronological order (user before assistant on ties)', async () => {
    const res = await call('GET', `/conversations/${C1}/messages`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.conversation).toEqual({
      id: C1,
      title: 'Bilan Alice',
      client_id: ATH1,
      client_name: 'Alice Martin',
      created_at: '2026-12-01T10:00:00.000Z',
      updated_at: '2026-12-03T10:00:00.000Z',
    });
    expect(json.messages.map((m: any) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(Object.keys(json.messages[0]).sort()).toEqual(['content', 'created_at', 'id', 'role']);
  });

  it('404 for another coach, a non-coach conversation, an unknown or malformed id', async () => {
    expect((await call('GET', `/conversations/${CB}/messages`)).status).toBe(404);
    expect((await call('GET', `/conversations/${CPLAIN}/messages`)).status).toBe(404);
    expect((await call('GET', `/conversations/99999999-9999-4999-8999-999999999999/messages`)).status).toBe(404);
    expect((await call('GET', `/conversations/not-a-uuid/messages`)).status).toBe(404);
  });
});

describe('POST /conversations', () => {
  it('201 general conversation', async () => {
    const res = await call('POST', '/conversations', A, {});
    expect(res.status).toBe(201);
    const { conversation } = await res.json();
    expect(conversation).toMatchObject({ title: null, client_id: null, client_name: null, message_count: 0 });
    const row = h.db.tables.ziko_ai_conversations.find((r: any) => r.id === conversation.id);
    expect(row.user_id).toBe(A);
    expect(row.plugin_context).toEqual({ context: 'coach' });
  });

  it('201 with an actively linked client, stored in plugin_context', async () => {
    const res = await call('POST', '/conversations', A, { client_id: ATH1 });
    expect(res.status).toBe(201);
    const { conversation } = await res.json();
    expect(conversation).toMatchObject({ client_id: ATH1, client_name: 'Alice Martin', message_count: 0 });
    const row = h.db.tables.ziko_ai_conversations.find((r: any) => r.id === conversation.id);
    expect(row.plugin_context).toEqual({ context: 'coach', client_id: ATH1 });
  });

  it('403 client_not_linked for revoked, expired, other-coach or unknown links', async () => {
    for (const cid of [ATH2, ATH3, '44444444-4444-4444-8444-444444444444']) {
      const res = await call('POST', '/conversations', A, { client_id: cid });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: 'client_not_linked' });
    }
    // coach B's active link to ATH2 does not help coach A, but works for B
    expect((await call('POST', '/conversations', B, { client_id: ATH2 })).status).toBe(201);
  });

  it('400 on a malformed client_id', async () => {
    expect((await call('POST', '/conversations', A, { client_id: 'abc' })).status).toBe(400);
    expect((await call('POST', '/conversations', A, { client_id: 42 })).status).toBe(400);
  });
});

describe('PATCH /conversations/:id', () => {
  it('200 renames (trimmed)', async () => {
    const res = await call('PATCH', `/conversations/${C1}`, A, { title: '  Nouveau titre  ' });
    expect(res.status).toBe(200);
    const { conversation } = await res.json();
    expect(conversation).toMatchObject({ id: C1, title: 'Nouveau titre', client_id: ATH1, client_name: 'Alice Martin' });
    expect(h.db.tables.ziko_ai_conversations.find((r: any) => r.id === C1).title).toBe('Nouveau titre');
  });

  it('400 on empty, whitespace-only, too long or non-string titles', async () => {
    for (const title of ['', '   ', 'x'.repeat(101), 5, undefined]) {
      expect((await call('PATCH', `/conversations/${C1}`, A, { title })).status).toBe(400);
    }
    expect((await call('PATCH', `/conversations/${C1}`, A, { title: 'x'.repeat(100) })).status).toBe(200);
  });

  it('404 for another coach (and the title is untouched), non-coach conversation, bad id', async () => {
    expect((await call('PATCH', `/conversations/${CB}`, A, { title: 'hack' })).status).toBe(404);
    expect(h.db.tables.ziko_ai_conversations.find((r: any) => r.id === CB).title).toBe('Secret B');
    expect((await call('PATCH', `/conversations/${CPLAIN}`, A, { title: 'hack' })).status).toBe(404);
    expect((await call('PATCH', `/conversations/zzz`, A, { title: 'hack' })).status).toBe(404);
  });
});

describe('DELETE /conversations/:id', () => {
  it('204 and removes the messages too', async () => {
    const res = await call('DELETE', `/conversations/${C1}`);
    expect(res.status).toBe(204);
    expect(h.db.tables.ziko_ai_conversations.some((r: any) => r.id === C1)).toBe(false);
    expect(h.db.tables.ziko_ai_messages.some((r: any) => r.conversation_id === C1)).toBe(false);
    expect(h.db.tables.ziko_ai_messages.some((r: any) => r.conversation_id === C2)).toBe(true);
  });

  it('404 for another coach and leaves their data intact', async () => {
    expect((await call('DELETE', `/conversations/${CB}`)).status).toBe(404);
    expect(h.db.tables.ziko_ai_conversations.some((r: any) => r.id === CB)).toBe(true);
    expect(h.db.tables.ziko_ai_messages.some((r: any) => r.conversation_id === CB)).toBe(true);
    expect((await call('DELETE', `/conversations/${CPLAIN}`)).status).toBe(404);
    expect(h.db.tables.ziko_ai_conversations.some((r: any) => r.id === CPLAIN)).toBe(true);
    expect((await call('DELETE', `/conversations/nope`)).status).toBe(404);
  });
});

describe('POST /chat/stream', () => {
  const chat = (body: unknown, user = A) => call('POST', '/chat/stream', user, body);
  const msgs = () => h.db.tables.ziko_ai_messages as any[];

  it('awaits the persistence: user saved before the model call, assistant saved before the response ends', async () => {
    h.db.delays['ziko_ai_messages:insert'] = 60;
    const res = await chat({ messages: [{ role: 'user', content: 'Bonjour coach' }], conversation_id: C1 });
    expect(res.status).toBe(200);
    // user message was already persisted when the model was invoked
    expect(h.messagesAtModelCall[0]).toBe(5 + 1);
    const text = await res.text(); // resolves only when the stream callback has returned
    expect(text).toContain('"type":"meta"');
    expect(text).toContain('[DONE]');
    const mine = msgs().filter((m) => m.conversation_id === C1);
    expect(mine.map((m) => `${m.role}:${m.content}`).slice(-2)).toEqual(['user:Bonjour coach', 'assistant:Salut coach']);
    expect(h.db.tables.ziko_ai_conversations.find((r: any) => r.id === C1).updated_at > '2026-12-22').toBe(true);
  });

  it('does not duplicate the user message and passes stored history + new message to the model', async () => {
    await (await chat({ messages: [{ role: 'user', content: 'Suite' }], conversation_id: C1 })).text();
    expect(msgs().filter((m) => m.conversation_id === C1 && m.content === 'Suite')).toHaveLength(1);
    const sent = h.streamCalls[0].messages.map((m: any) => m.content);
    expect(sent).toEqual(['  Comment va\n Alice ?  ', 'Bien', 'Merci', 'Suite']);
  });

  it('persists what was produced when the stream fails midway', async () => {
    h.streamImpl = async function* () {
      yield { type: 'text-delta', text: 'Debut' };
      throw new Error('upstream down');
    };
    const text = await (await chat({ messages: [{ role: 'user', content: 'Q' }], conversation_id: C2 })).text();
    expect(text).toContain('"type":"error"');
    const mine = msgs().filter((m) => m.conversation_id === C2).slice(-2);
    expect(mine.map((m) => `${m.role}:${m.content}`)).toEqual(['user:Q', 'assistant:Debut']);
  });

  it('keeps the user message even if the model produced nothing', async () => {
    h.streamImpl = async function* () { throw new Error('fail at once'); };
    await (await chat({ messages: [{ role: 'user', content: 'Perdu ?' }], conversation_id: C2 })).text();
    const mine = msgs().filter((m) => m.conversation_id === C2);
    expect(mine.some((m) => m.role === 'user' && m.content === 'Perdu ?')).toBe(true);
    expect(mine.some((m) => m.role === 'assistant')).toBe(false);
  });

  it('creates a general conversation, titles it from the first message (<=100 chars)', async () => {
    const long = 'M'.repeat(150);
    const text = await (await chat({ messages: [{ role: 'user', content: long }] })).text();
    const id = JSON.parse(text.split('\n')[0].replace('data: ', '')).conversation_id;
    const row = h.db.tables.ziko_ai_conversations.find((r: any) => r.id === id);
    expect(row.user_id).toBe(A);
    expect(row.plugin_context).toEqual({ context: 'coach' });
    expect(row.title).toBe('M'.repeat(100));
    expect(h.streamCalls[0].system).not.toContain('Athlète de cette conversation');
  });

  it('does not overwrite an existing title', async () => {
    await (await chat({ messages: [{ role: 'user', content: 'autre' }], conversation_id: C1 })).text();
    expect(h.db.tables.ziko_ai_conversations.find((r: any) => r.id === C1).title).toBe('Bilan Alice');
  });

  it('creation with client_id: stored in plugin_context and injected in the system prompt', async () => {
    const text = await (await chat({ messages: [{ role: 'user', content: 'Analyse' }], client_id: ATH1 })).text();
    const id = JSON.parse(text.split('\n')[0].replace('data: ', '')).conversation_id;
    expect(h.db.tables.ziko_ai_conversations.find((r: any) => r.id === id).plugin_context).toEqual({ context: 'coach', client_id: ATH1 });
    const system = h.streamCalls[0].system as string;
    expect(system).toContain('Alice Martin');
    expect(system).toContain(ATH1);
    expect(system).toContain('analyze_client');
  });

  it('an existing athlete-scoped conversation also gets the athlete block', async () => {
    await (await chat({ messages: [{ role: 'user', content: 'Et ensuite ?' }], conversation_id: C1 })).text();
    expect(h.streamCalls[0].system).toContain(`Alice Martin (id: ${ATH1})`);
  });

  it('client_id is ignored when conversation_id is given (even an unlinked one)', async () => {
    const res = await chat({ messages: [{ role: 'user', content: 'x' }], conversation_id: C2, client_id: ATH2 });
    expect(res.status).toBe(200);
    await res.text();
    expect(h.db.tables.ziko_ai_conversations.find((r: any) => r.id === C2).plugin_context).toEqual({ context: 'coach' });
  });

  it('403 client_not_linked and 400 invalid client_id at creation; nothing is created', async () => {
    const before = h.db.tables.ziko_ai_conversations.length;
    const res = await chat({ messages: [{ role: 'user', content: 'x' }], client_id: ATH2 });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'client_not_linked' });
    expect((await chat({ messages: [{ role: 'user', content: 'x' }], client_id: 'bad' })).status).toBe(400);
    expect(h.db.tables.ziko_ai_conversations.length).toBe(before);
    expect(h.streamCalls).toHaveLength(0);
  });

  it('404 for another coach conversation or a non-coach conversation; nothing persisted, model not called', async () => {
    const before = msgs().length;
    expect((await chat({ messages: [{ role: 'user', content: 'x' }], conversation_id: CB })).status).toBe(404);
    expect((await chat({ messages: [{ role: 'user', content: 'x' }], conversation_id: CPLAIN })).status).toBe(404);
    expect((await chat({ messages: [{ role: 'user', content: 'x' }], conversation_id: 'junk' })).status).toBe(404);
    expect(msgs().length).toBe(before);
    expect(h.streamCalls).toHaveLength(0);
  });

  it('accepts the X-Conversation-Id header', async () => {
    const res = await call('POST', '/chat/stream', A, { messages: [{ role: 'user', content: 'hdr' }] }, { 'X-Conversation-Id': C2 });
    await res.text();
    expect(msgs().some((m) => m.conversation_id === C2 && m.content === 'hdr')).toBe(true);
  });
});
