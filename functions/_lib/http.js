// Shared helpers for the Pages Functions API under /api/*.

export const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });

export const text = (value, maxLength) =>
  typeof value === 'string' ? value.trim().slice(0, maxLength) : '';

export const hasHeaderInjection = (value) => /[\r\n]/.test(value);

export const isEmail = (value) =>
  typeof value === 'string' && value.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(value);

export async function readJson(request) {
  const contentType = request.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) return null;
  try {
    const body = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

/**
 * Verifies a Cloudflare Turnstile token. Returns { ok, skipped, error }.
 * skipped=true means the site has no Turnstile secret configured.
 */
export async function verifyTurnstile(env, token, remoteIp, expectedAction) {
  const secret = env.TURNSTILE_SECRET_KEY;
  if (!secret) return { ok: false, skipped: true, error: 'turnstile_not_configured' };
  if (!token) return { ok: false, skipped: false, error: 'missing_token' };

  const body = new URLSearchParams({ secret, response: token });
  if (remoteIp) body.set('remoteip', remoteIp);

  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(8000)
    });
    const data = await res.json();
    if (!data?.success) return { ok: false, skipped: false, error: 'turnstile_failed' };
    if (expectedAction && data.action && data.action !== expectedAction) {
      return { ok: false, skipped: false, error: 'turnstile_action_mismatch' };
    }
    return { ok: true, skipped: false };
  } catch {
    return { ok: false, skipped: false, error: 'turnstile_unreachable' };
  }
}
