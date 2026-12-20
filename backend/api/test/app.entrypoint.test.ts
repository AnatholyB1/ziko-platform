// Regression guards for two production incidents on the coach CRM (2026-12-20):
//  1. `api/app.ts` (the real Vercel entrypoint) did not export PUT, so every PUT answered a
//     platform-level 405 without CORS headers -> browsers reported a "CORS error".
//  2. The web app calls the API with `credentials: 'include'`, which the browser only accepts when
//     the response carries `Access-Control-Allow-Credentials: true`.
// In-process `app.request()` tests never go through the Vercel entrypoint nor a browser's CORS
// rules, so they could not catch either. These tests do.
import { describe, expect, it, vi } from 'vitest';

// Importing the app instantiates Supabase/Resend clients at module load: give them inert
// placeholder values (never used — no test here reaches a handler that talks to them).
vi.hoisted(() => {
  process.env.SUPABASE_URL ??= 'http://127.0.0.1:54321';
  process.env.SUPABASE_PUBLISHABLE_KEY ??= 'test-publishable-key';
  process.env.SUPABASE_SERVICE_KEY ??= 'test-service-key';
  process.env.RESEND_API_KEY ??= 're_test_placeholder';
});

// Native PDF-rendering binding pulled in by the imports module; irrelevant here and absent on some platforms.
vi.mock('@napi-rs/canvas', () => ({}));

import app from '../src/app';
import * as entrypoint from '../api/app';

describe('Vercel entrypoint (api/app.ts)', () => {
  it('exports a handler for every HTTP method used by a registered route', () => {
    const methods = new Set(app.routes.map((r) => r.method).filter((m) => m !== 'ALL'));
    expect(methods.size).toBeGreaterThan(0);

    const exported = entrypoint as unknown as Record<string, unknown>;
    const missing = [...methods].filter((m) => typeof exported[m] !== 'function');
    expect(missing, `routes use ${missing.join(', ')} but api/app.ts does not export it`).toEqual([]);
  });

  it('exports PUT (programs, client dashboards, clients, imports depend on it)', () => {
    expect(typeof (entrypoint as unknown as Record<string, unknown>).PUT).toBe('function');
  });
});

describe('CORS for the web coach CRM', () => {
  const preflight = (origin: string, method = 'PUT') =>
    app.request('/coach/programs/00000000-0000-0000-0000-000000000000', {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });

  it.each(['https://ziko-app.com', 'https://www.ziko-app.com'])(
    'allows %s with credentials and every method the CRM uses',
    async (origin) => {
      const res = await preflight(origin);
      expect(res.headers.get('access-control-allow-origin')).toBe(origin);
      expect(res.headers.get('access-control-allow-credentials')).toBe('true');
      const methods = res.headers.get('access-control-allow-methods') ?? '';
      for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) expect(methods).toContain(m);
    },
  );

  it('does not allow an unknown origin', async () => {
    const res = await preflight('https://evil.example');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('also sends the CORS headers on the actual (non-preflight) response', async () => {
    const res = await app.request('/health', { headers: { Origin: 'https://ziko-app.com' } });
    expect(res.headers.get('access-control-allow-origin')).toBe('https://ziko-app.com');
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
  });
});
