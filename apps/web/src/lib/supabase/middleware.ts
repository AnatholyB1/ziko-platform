// [VERIFIED: Context7 /supabase/ssr 2026-05]
// Cookie propagation requires writing to BOTH request and response stores.
import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

export async function updateSession(request: NextRequest): Promise<NextResponse> {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet) => {
          cookiesToSet.forEach(({ name, value }) => {
            request.cookies.set(name, value);
          });
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => {
            response.cookies.set(name, value, options);
          });
        },
      },
    }
  );

  // CRITICAL: getUser() triggers refresh if access token expired.
  // Do NOT branch logic before this call.
  const { error } = await supabase.auth.getUser();

  // A stale/revoked refresh token can never recover: drop the Supabase auth
  // cookies so the user is treated as signed out instead of erroring on every request.
  if (error && (error as { code?: string }).code === 'refresh_token_not_found') {
    for (const { name } of request.cookies.getAll()) {
      if (name.startsWith('sb-') && name.includes('-auth-token')) {
        request.cookies.delete(name);
        response.cookies.set(name, '', { maxAge: 0, path: '/' });
      }
    }
  }

  return response;
}
