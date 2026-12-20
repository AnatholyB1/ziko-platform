#!/usr/bin/env node
// Post-deploy smoke test: checks the DEPLOYED API the way a browser on the web app would.
// In-process unit tests cannot see platform-level behaviour (Vercel entrypoint exports, 405s
// without CORS headers) — this can.
//
//   node scripts/smoke-api-cors.mjs [apiBase] [webOrigin]
//   node scripts/smoke-api-cors.mjs https://api.ziko-app.com https://ziko-app.com
//
// No credentials needed: unauthenticated calls must answer 401 (the app ran), never 405/404 from the platform.
const api = (process.argv[2] ?? 'https://api.ziko-app.com').replace(/\/$/, '');
const origin = process.argv[3] ?? 'https://ziko-app.com';
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const probe = `${api}/coach/programs/00000000-0000-0000-0000-000000000000`;

let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

for (const method of METHODS) {
  const pre = await fetch(probe, {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': method,
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  });
  check(pre.status === 204, `preflight ${method}`, `status ${pre.status}`);
  check(pre.headers.get('access-control-allow-origin') === origin, `preflight ${method} allows ${origin}`);
  check(pre.headers.get('access-control-allow-credentials') === 'true', `preflight ${method} allows credentials`);
  check((pre.headers.get('access-control-allow-methods') ?? '').includes(method), `preflight ${method} listed in allow-methods`);

  const res = await fetch(probe, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : '{}',
  });
  check(res.status === 401, `${method} reaches the app (expects 401 without a token)`, `status ${res.status}`);
  check(res.headers.get('access-control-allow-origin') === origin, `${method} response carries CORS headers`);
}

process.exit(failures ? 1 : 0);
