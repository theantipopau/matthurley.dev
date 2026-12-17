// POST /api/contact — validates a project inquiry, verifies Turnstile, and
// sends the message by email through the matthurley-contact-mail Worker
// (Cloudflare Email Sending).
//
// Required environment variables (Cloudflare Pages project settings):
//   TURNSTILE_SECRET_KEY  Cloudflare Turnstile secret key
//   MAIL_WORKER_URL       URL of the contact-mail Worker (workers/contact-mail)
//   MAIL_WORKER_SECRET    Shared secret that matches the Worker's MAIL_SECRET

import { json, readJson, text, isEmail, hasHeaderInjection, verifyTurnstile } from '../_lib/http.js';

const NOT_CONFIGURED =
  'The inquiry form is not open yet. Please email matt@matthurley.dev directly.';

const escapeHtml = (value) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export async function onRequestPost({ request, env }) {
  const body = await readJson(request);
  if (!body) return json({ ok: false, error: 'Invalid request. Please send the form again.' }, 400);

  // Honeypot: real visitors never see or fill this field.
  if (text(body.company_website, 200)) return json({ ok: true });

  if (!env.TURNSTILE_SECRET_KEY || !env.MAIL_WORKER_URL || !env.MAIL_WORKER_SECRET) {
    return json({ ok: false, code: 'not_configured', error: NOT_CONFIGURED }, 503);
  }

  const name = text(body.name, 120);
  const email = text(body.email, 254);
  const organisation = text(body.organisation, 160);
  const projectType = text(body.projectType, 80);
  const budget = text(body.budget, 80);
  const message = text(body.message, 5000);

  const fields = { name, email, organisation, projectType, budget, message };
  if (!name || name.length < 2 || hasHeaderInjection(name)) {
    return json({ ok: false, error: 'Please enter your name.' }, 400);
  }
  if (!isEmail(email) || hasHeaderInjection(email)) {
    return json({ ok: false, error: 'Please enter a valid email address.' }, 400);
  }
  if (message.length < 10) {
    return json({ ok: false, error: 'Please add a little more detail (at least 10 characters).' }, 400);
  }
  if ([organisation, projectType, budget].some(hasHeaderInjection)) {
    return json({ ok: false, error: 'Please remove line breaks from the short fields.' }, 400);
  }

  const ip = request.headers.get('CF-Connecting-IP') || '';
  const turnstile = await verifyTurnstile(env, text(body.turnstileToken, 4096), ip, 'contact');
  if (!turnstile.ok) {
    const error =
      turnstile.error === 'missing_token'
        ? 'Please complete the spam check and try again.'
        : 'The spam check did not pass. Please try again.';
    return json({ ok: false, code: turnstile.error, error }, 400);
  }

  const subjectName = name.replace(/\s+/g, ' ').slice(0, 60);
  const subject = `Project inquiry from ${subjectName}${organisation ? ` (${organisation})` : ''}`;
  const lines = [
    `Name: ${fields.name}`,
    `Email: ${fields.email}`,
    organisation && `Organisation: ${organisation}`,
    projectType && `Project type: ${projectType}`,
    budget && `Budget / timeline: ${budget}`,
    '',
    'Message:',
    fields.message,
    '',
    `Sent from matthurley.dev/contact`
  ].filter(Boolean);

  const html = `
    <h2 style="margin:0 0 16px;font-family:system-ui,sans-serif">New project inquiry</h2>
    <table style="border-collapse:collapse;font-family:system-ui,sans-serif;font-size:14px">
      <tr><td style="padding:4px 12px 4px 0;color:#666">Name</td><td>${escapeHtml(fields.name)}</td></tr>
      <tr><td style="padding:4px 12px 4px 0;color:#666">Email</td><td>${escapeHtml(fields.email)}</td></tr>
      ${organisation ? `<tr><td style="padding:4px 12px 4px 0;color:#666">Organisation</td><td>${escapeHtml(organisation)}</td></tr>` : ''}
      ${projectType ? `<tr><td style="padding:4px 12px 4px 0;color:#666">Project type</td><td>${escapeHtml(projectType)}</td></tr>` : ''}
      ${budget ? `<tr><td style="padding:4px 12px 4px 0;color:#666">Budget / timeline</td><td>${escapeHtml(budget)}</td></tr>` : ''}
    </table>
    <hr style="border:none;border-top:1px solid #ddd;margin:16px 0">
    <p style="white-space:pre-wrap;font-family:system-ui,sans-serif;font-size:14px;line-height:1.6">${escapeHtml(fields.message)}</p>
    <p style="font-family:system-ui,sans-serif;font-size:12px;color:#777">Reply directly to this email to answer ${escapeHtml(fields.name)}.</p>
  `;

  try {
    const res = await fetch(env.MAIL_WORKER_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.MAIL_WORKER_SECRET}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        replyTo: fields.email,
        subject,
        text: lines.join('\n'),
        html
      }),
      signal: AbortSignal.timeout(10000)
    });

    if (!res.ok) {
      console.error(`[contact] Mail Worker responded ${res.status}`);
      return json({ ok: false, code: 'send_failed', error: 'The message could not be sent right now. Please email matt@matthurley.dev directly.' }, 502);
    }
  } catch (error) {
    console.error('[contact] Mail Worker request failed', error instanceof Error ? error.message : 'unknown error');
    return json({ ok: false, code: 'send_failed', error: 'The message could not be sent right now. Please email matt@matthurley.dev directly.' }, 502);
  }

  return json({ ok: true });
}

export async function onRequest() {
  return json({ ok: false, error: 'Method not allowed.' }, 405);
}
