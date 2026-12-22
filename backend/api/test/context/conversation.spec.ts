/**
 * appendMessages / getOrCreateConversation: deterministic ordering + updated_at bump.
 * Uses an in-memory Supabase fake (no network).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeDb } from '../helpers/fakeSupabase.js';

const fake = new FakeDb();
vi.mock('../../src/tools/db.js', () => ({ clientForUser: () => fake }));

import { appendMessages, getOrCreateConversation } from '../../src/context/conversation.js';

const CONV = '11111111-1111-4111-8111-111111111111';
const OWNER = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  fake.reset();
  fake.tables.ziko_ai_conversations = [
    { id: CONV, user_id: OWNER, title: null, plugin_context: {}, created_at: '2020-01-01T00:00:00.000Z', updated_at: '2020-01-01T00:00:00.000Z' },
  ];
});
afterEach(() => vi.useRealTimers());

describe('appendMessages', () => {
  it('gives strictly increasing explicit created_at values (+1 ms per message)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T10:00:00.000Z'));
    await appendMessages(CONV, [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'a' },
    ]);
    const rows = fake.tables.ziko_ai_messages;
    expect(rows.map((r) => r.created_at)).toEqual(['2026-12-22T10:00:00.000Z', '2026-12-22T10:00:00.001Z']);
  });

  it('bumps the parent conversation updated_at to the last message timestamp', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T10:00:00.000Z'));
    await appendMessages(CONV, [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'a' },
    ]);
    expect(fake.tables.ziko_ai_conversations[0].updated_at).toBe('2026-12-22T10:00:00.001Z');
  });

  it('does not touch anything when the batch is empty', async () => {
    await appendMessages(CONV, []);
    expect(fake.tables.ziko_ai_messages ?? []).toHaveLength(0);
    expect(fake.tables.ziko_ai_conversations[0].updated_at).toBe('2020-01-01T00:00:00.000Z');
  });

  it('does not throw and skips the touch when the insert fails', async () => {
    fake.failures['ziko_ai_messages:insert'] = 'boom';
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(appendMessages(CONV, [{ role: 'user', content: 'q' }])).resolves.toBeUndefined();
    expect(fake.tables.ziko_ai_conversations[0].updated_at).toBe('2020-01-01T00:00:00.000Z');
    err.mockRestore();
  });
});

describe('getOrCreateConversation history order', () => {
  it('orders legacy rows sharing one created_at with user before assistant', async () => {
    const t = '2026-01-01T00:00:00.000Z';
    // inserted in the "wrong" physical order on purpose
    fake.tables.ziko_ai_messages = [
      { id: 'b', conversation_id: CONV, role: 'assistant', content: 'a1', created_at: t },
      { id: 'a', conversation_id: CONV, role: 'user', content: 'q1', created_at: t },
      { id: 'c', conversation_id: CONV, role: 'user', content: 'q2', created_at: '2026-01-01T00:00:05.000Z' },
    ];
    const { history } = await getOrCreateConversation(OWNER, CONV);
    expect(history.map((m) => m.content)).toEqual(['q1', 'a1', 'q2']);
  });

  it("'user' sorts after 'assistant' alphabetically (descending role = user first)", () => {
    expect('user' > 'assistant').toBe(true);
  });

  it('keeps appended messages in order across turns', async () => {
    await appendMessages(CONV, [
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
    ]);
    await new Promise((r) => setTimeout(r, 5));
    await appendMessages(CONV, [
      { role: 'user', content: 'q2' },
      { role: 'assistant', content: 'a2' },
    ]);
    const { history } = await getOrCreateConversation(OWNER, CONV);
    expect(history.map((m) => m.content)).toEqual(['q1', 'a1', 'q2', 'a2']);
  });
});
