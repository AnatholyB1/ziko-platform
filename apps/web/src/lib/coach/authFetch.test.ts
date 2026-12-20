import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const getSession = vi.fn();
vi.mock('@/lib/supabase/client', () => ({
  createClientSupabase: () => ({ auth: { getSession } }),
}));

import { coachFetch } from './authFetch';

// Regression: removing a client, private notes and tags used `fetch(..., { credentials: 'include' })`
// with no token. The API only accepts `Authorization: Bearer <jwt>`, so they always got a 401.
describe('coachFetch', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockResolvedValue({ ok: true, status: 200 } as Response);
  });
  afterEach(() => {
    fetchMock.mockReset();
    getSession.mockReset();
    vi.unstubAllGlobals();
  });

  it('adds the Supabase access token as a Bearer header and keeps other options', async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: 'jwt-123' } } });
    await coachFetch('https://api.example.test/coach/x', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example.test/coach/x');
    expect(init.method).toBe('PUT');
    expect(init.body).toBe('{}');
    expect((init.headers as Headers).get('Authorization')).toBe('Bearer jwt-123');
    expect((init.headers as Headers).get('Content-Type')).toBe('application/json');
  });

  it('sends no Authorization header when there is no session', async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    await coachFetch('https://api.example.test/coach/x');
    expect((fetchMock.mock.calls[0][1].headers as Headers).has('Authorization')).toBe(false);
  });
});
