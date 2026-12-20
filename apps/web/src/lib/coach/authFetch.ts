'use client';
import { createClientSupabase } from '@/lib/supabase/client';

/**
 * fetch() for the coach API (api.ziko-app.com) from the browser.
 *
 * The API authenticates with a Bearer JWT only (no cookie auth), so every browser-side call
 * MUST carry `Authorization: Bearer <access_token>`. Calls that only set `credentials: 'include'`
 * always got a 401 (client removal, private notes and tags silently did nothing).
 */
export async function coachFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const {
    data: { session },
  } = await createClientSupabase().auth.getSession();

  const headers = new Headers(init.headers);
  if (session?.access_token) headers.set('Authorization', `Bearer ${session.access_token}`);

  return fetch(url, { ...init, headers });
}
