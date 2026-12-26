import { createClient, SupabaseClient, User } from '@supabase/supabase-js';

const SUPER_ADMIN_EMAIL = 'tillurdizzy@gmail.com';
const FALLBACK_SUPABASE_URL = 'https://scvnxvnrhsloieranhht.supabase.co';
const FALLBACK_SUPABASE_KEY = 'sb_publishable_iIvS5C3M6lpimht4HN9gBw_jsjrfYHl';

export type AuthResult =
  | { ok: true; user: User; client: SupabaseClient }
  | { ok: false; response: Response };

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
    },
  });
}

export async function requireAdmin(request: Request): Promise<AuthResult> {
  const authHeader = request.headers.get('authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();

  if (!token) {
    return {
      ok: false,
      response: jsonResponse({ error: 'Authentication required.' }, 401),
    };
  }

  const supabaseUrl =
    process.env['supabaseUrl'] ||
    process.env['SUPABASE_URL'] ||
    FALLBACK_SUPABASE_URL;
  const supabaseKey =
    process.env['supabaseKey'] ||
    process.env['SUPABASE_ANON_KEY'] ||
    FALLBACK_SUPABASE_KEY;

  const client = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });

  try {
    const { data, error } = await client.auth.getUser(token);
    if (error || !data?.user) {
      return {
        ok: false,
        response: jsonResponse({ error: 'Invalid or expired session.' }, 401),
      };
    }

    const email = (data.user.email ?? '').trim().toLowerCase();
    if (email === SUPER_ADMIN_EMAIL) {
      return { ok: true, user: data.user, client };
    }

    const { data: owner, error: ownerError } = await client
      .from('owners')
      .select('is_admin')
      .eq('uuid', data.user.id)
      .maybeSingle();

    if (ownerError) {
      console.error('Archive auth admin lookup failed:', ownerError.message);
      return {
        ok: false,
        response: jsonResponse({ error: 'Could not verify administrator permissions.' }, 403),
      };
    }

    if (!owner?.is_admin) {
      return {
        ok: false,
        response: jsonResponse({ error: 'Administrator access required.' }, 403),
      };
    }

    return { ok: true, user: data.user, client };
  } catch (err) {
    console.error('Archive auth verification error:', err);
    return {
      ok: false,
      response: jsonResponse({ error: 'Authentication check failed.' }, 500),
    };
  }
}
