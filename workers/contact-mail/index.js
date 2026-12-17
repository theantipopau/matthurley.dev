// Small mail relay for the matthurley.dev contact form.
// The Pages Function at functions/api/contact.js calls this Worker with the
// shared secret in MAIL_SECRET. The Worker then sends the message through
// Cloudflare Email Sending to the verified destination address.

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });

const isEmail = (value) =>
  typeof value === 'string' && value.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(value);

const clean = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);

    const auth = request.headers.get('authorization') || '';
    if (!env.MAIL_SECRET || auth !== `Bearer ${env.MAIL_SECRET}`) {
      return json({ ok: false, error: 'unauthorized' }, 401);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: 'bad_request' }, 400);
    }

    const replyTo = clean(body?.replyTo, 254);
    const subject = clean(body?.subject, 200);
    const text = clean(body?.text, 20000);
    const html = clean(body?.html, 50000);

    if (!isEmail(replyTo) || !subject || /[\r\n]/.test(subject) || text.length < 10) {
      return json({ ok: false, error: 'bad_request' }, 400);
    }

    try {
      const result = await env.EMAIL.send({
        to: 'matt.hurley91@gmail.com',
        from: 'website@matthurley.dev',
        replyTo,
        subject,
        text,
        html
      });
      return json({ ok: true, id: result?.messageId || '' });
    } catch (error) {
      console.error('[contact-mail] send failed', error?.code || 'unknown', error?.message || '');
      return json({ ok: false, error: 'send_failed' }, 502);
    }
  }
};
