// POST /api/subscribe — adds an email address to the writing list through
// Buttondown. Buttondown handles double opt-in and unsubscribe links.
//
// Required environment variables (Cloudflare Pages project settings):
//   BUTTONDOWN_API_KEY   Buttondown API key with subscriber write access
// Optional:
//   TURNSTILE_SECRET_KEY if set, a Turnstile token is verified as well
//   TURNSTILE_SITE_KEY is not needed here (PUBLIC_TURNSTILE_SITE_KEY is the build-time widget key)

import { json, readJson, text, isEmail, verifyTurnstile } from '../_lib/http.js';

const NOT_CONFIGURED =
  'The email list is not open yet. Use the RSS feed, or email matt@matthurley.dev to hear about new posts.';

export async function onRequestPost({ request, env }) {
  const body = await readJson(request);
  if (!body) return json({ ok: false, error: 'Invalid request. Please try again.' }, 400);

  if (text(body.company_website, 200)) return json({ ok: true });

  if (!env.BUTTONDOWN_API_KEY) {
    return json({ ok: false, code: 'not_configured', error: NOT_CONFIGURED }, 503);
  }

  const email = text(body.email, 254).toLowerCase();
  if (!isEmail(email)) {
    return json({ ok: false, error: 'Please enter a valid email address.' }, 400);
  }

  if (env.TURNSTILE_SECRET_KEY) {
    const ip = request.headers.get('CF-Connecting-IP') || '';
    const turnstile = await verifyTurnstile(env, text(body.turnstileToken, 4096), ip, 'subscribe');
    if (!turnstile.ok) {
      return json(
        {
          ok: false,
          code: turnstile.error,
          error: turnstile.error === 'missing_token'
            ? 'Please complete the spam check and try again.'
            : 'The spam check did not pass. Please try again.'
        },
        400
      );
    }
  }

  try {
    const res = await fetch('https://api.buttondown.com/v1/subscribers', {
      method: 'POST',
      headers: {
        Authorization: `Token ${env.BUTTONDOWN_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ email_address: email, tags: ['website'] }),
      signal: AbortSignal.timeout(10000)
    });

    // 200/201 = created. 409 or a body mentioning "exists" = already on the
    // list; return the same message so the form does not reveal who is subscribed.
    const raw = await res.text();
    if (res.ok || res.status === 409 || /already|exists/i.test(raw)) {
      return json({ ok: true });
    }

    console.error(`[subscribe] Buttondown responded ${res.status}`);
    return json({ ok: false, code: 'subscribe_failed', error: 'The subscription could not be saved right now. Please try again later.' }, 502);
  } catch (error) {
    console.error('[subscribe] Buttondown request failed', error instanceof Error ? error.message : 'unknown error');
    return json({ ok: false, code: 'subscribe_failed', error: 'The subscription could not be saved right now. Please try again later.' }, 502);
  }
}

export async function onRequest() {
  return json({ ok: false, error: 'Method not allowed.' }, 405);
}
