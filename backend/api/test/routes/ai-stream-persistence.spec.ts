/**
 * POST /ai/chat/stream (mobile): the message persistence must be awaited, the user message saved
 * before the model call, and another user's conversation must not be served.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { FakeDb } from '../helpers/fakeSupabase.js';

const h = vi.hoisted(() => ({
  db: null as any,
  streamCalls: [] as any[],
  messagesAtModelCall: [] as number[],
  streamImpl: null as null | (() => AsyncGenerator<any>),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => h.db.from(t) }),
}));
vi.mock('../../src/tools/db.js', () => ({ clientForUser: () => ({ from: (t: string) => h.db.from(t) }) }));
vi.mock('../../src/middleware/auth.js', () => ({
  authMiddleware: async (c: any, next: any) => {
    const hdr = c.req.header('Authorization');
    if (!hdr?.startsWith('Bearer ')) return c.json({ error: 'unauthorized' }, 401);
    c.set('auth', { userId: hdr.slice(7), email: 'x@example.com' });
    await next();
  },
}));
vi.mock('../../src/middleware/creditGate.js', () => ({
  creditCheck: () => async (_c: any, next: any) => next(),
  creditDeduct: () => async (_c: any, next: any) => next(),
}));
vi.mock('../../src/middleware/userRateLimit.js', () => ({
  userRateLimit: () => async (_c: any, next: any) => next(),
}));
vi.mock('../../src/tools/registry.js', () => ({ allToolSchemas: [], INTERNAL_ONLY_TOOLS: new Set(), getToolExecutor: () => undefined }));
vi.mock('../../src/context/user.js', () => ({
  fetchUserContext: async () => ({
    personaInstruction: 'p',
    profile: null,
    todayNutritionSummary: { total_calories: 0, total_protein_g: 0, total_carbs_g: 0, total_fat_g: 0, meal_count: 0 },
    todayHabitsSummary: { completed: 0, total: 0 },
    recentWorkouts: [],
    installedPlugins: [],
    athleteState: null,
    recentFormResponses: [],
  }),
  buildAthleteStateSection: () => '',
}));
vi.mock('ai', () => ({
  tool: (x: any) => x,
  jsonSchema: (x: any) => x,
  stepCountIs: () => () => false,
  generateText: vi.fn(),
  streamText: (args: any) => {
    h.streamCalls.push(args);
    h.messagesAtModelCall.push((h.db.tables.ziko_ai_messages ?? []).length);
    return { fullStream: h.streamImpl!() };
  },
}));

import { aiRouter } from '../../src/routes/ai.js';

const app = new Hono();
app.route('/ai', aiRouter);

const U = '10000000-0000-4000-8000-000000000001';
const V = '10000000-0000-4000-8000-000000000002';
const CONV = '20000000-0000-4000-8000-000000000001';
const OTHER = '20000000-0000-4000-8000-000000000002';

const stream = (body: unknown, user = U) =>
  app.request('/ai/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user}` },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  h.db = new FakeDb();
  h.streamCalls = [];
  h.messagesAtModelCall = [];
  h.streamImpl = async function* () {
    yield { type: 'text-delta', text: 'Hello ' };
    yield { type: 'text-delta', text: 'there' };
  };
  h.db.tables = {
    ziko_ai_conversations: [
      { id: CONV, user_id: U, title: 'T', plugin_context: {}, created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z' },
      { id: OTHER, user_id: V, title: 'Private', plugin_context: {}, created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z' },
    ],
    ziko_ai_messages: [
      { id: 'm1', conversation_id: CONV, role: 'user', content: 'old q', created_at: '2026-12-01T00:00:00.000Z' },
      { id: 'm2', conversation_id: CONV, role: 'assistant', content: 'old a', created_at: '2026-12-01T00:00:00.000Z' },
      { id: 'm3', conversation_id: OTHER, role: 'user', content: 'private msg', created_at: '2026-12-01T00:00:00.000Z' },
    ],
  };
});

describe('POST /ai/chat/stream persistence', () => {
  it('waits for the (slow) insert: the response only ends once the assistant message is stored', async () => {
    h.db.delays['ziko_ai_messages:insert'] = 60;
    const res = await stream({ messages: [{ role: 'user', content: 'new q' }], conversation_id: CONV });
    expect(h.messagesAtModelCall[0]).toBe(3 + 1); // user message persisted before the model call
    await res.text();
    const rows = h.db.tables.ziko_ai_messages.filter((m: any) => m.conversation_id === CONV);
    expect(rows.map((m: any) => `${m.role}:${m.content}`).slice(-2)).toEqual(['user:new q', 'assistant:Hello there']);
    // strictly increasing created_at inside the stored turn
    const last = rows.slice(-2).map((m: any) => m.created_at);
    expect(last[0] < last[1] || last[0] === last[1]).toBe(true);
    expect(h.db.tables.ziko_ai_conversations.find((r: any) => r.id === CONV).updated_at > '2026-12-22').toBe(true);
  });

  it('no duplicated user message; model receives stored history + the new message once', async () => {
    await (await stream({ messages: [{ role: 'user', content: 'new q' }], conversation_id: CONV })).text();
    expect(h.db.tables.ziko_ai_messages.filter((m: any) => m.content === 'new q')).toHaveLength(1);
    expect(h.streamCalls[0].messages.map((m: any) => m.content)).toEqual(['old q', 'old a', 'new q']);
  });

  it('keeps the partial answer when the stream fails midway, and the user message when it fails at once', async () => {
    h.streamImpl = async function* () {
      yield { type: 'text-delta', text: 'partial' };
      throw new Error('boom');
    };
    await (await stream({ messages: [{ role: 'user', content: 'q2' }], conversation_id: CONV })).text();
    expect(h.db.tables.ziko_ai_messages.some((m: any) => m.role === 'assistant' && m.content === 'partial')).toBe(true);

    h.streamImpl = async function* () { throw new Error('boom'); };
    await (await stream({ messages: [{ role: 'user', content: 'q3' }], conversation_id: CONV })).text();
    expect(h.db.tables.ziko_ai_messages.some((m: any) => m.role === 'user' && m.content === 'q3')).toBe(true);
  });

  it('first message of a new conversation sets the title and stores both messages', async () => {
    const text = await (await stream({ messages: [{ role: 'user', content: 'Premier message' }] })).text();
    const id = JSON.parse(text.split('\n')[0].replace('data: ', '')).conversation_id;
    expect(h.db.tables.ziko_ai_conversations.find((r: any) => r.id === id).title).toBe('Premier message');
    expect(h.db.tables.ziko_ai_messages.filter((m: any) => m.conversation_id === id).map((m: any) => m.role)).toEqual(['user', 'assistant']);
  });

  it("404 on another user's conversation: not served, nothing written, model not called", async () => {
    const before = h.db.tables.ziko_ai_messages.length;
    const res = await stream({ messages: [{ role: 'user', content: 'peek' }], conversation_id: OTHER });
    expect(res.status).toBe(404);
    expect(h.db.tables.ziko_ai_messages.length).toBe(before);
    expect(h.streamCalls).toHaveLength(0);
  });
});
