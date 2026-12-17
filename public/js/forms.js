// Contact and email-subscribe forms, plus the shared Cloudflare Turnstile
// widget loader. Runs on the pages that include it and re-runs after every
// Astro view-transition navigation.

(function () {
  let turnstilePromise = null;

  function loadTurnstile() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (turnstilePromise) return turnstilePromise;

    turnstilePromise = new Promise((resolve, reject) => {
      window.__mhTurnstileReady = () => resolve(window.turnstile);
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__mhTurnstileReady';
      script.async = true;
      script.defer = true;
      script.onerror = () => {
        turnstilePromise = null;
        reject(new Error('Turnstile failed to load'));
      };
      document.head.appendChild(script);
    });
    return turnstilePromise;
  }

  function mountTurnstile(root) {
    root.querySelectorAll('[data-turnstile]').forEach((slot) => {
      if (slot.dataset.widgetId || !slot.dataset.sitekey) return;
      loadTurnstile()
        .then((turnstile) => {
          if (slot.dataset.widgetId || !slot.isConnected) return;
          slot.dataset.widgetId = turnstile.render(slot, {
            sitekey: slot.dataset.sitekey,
            action: slot.dataset.action || 'form',
            theme: 'auto'
          });
        })
        .catch((error) => {
          console.error('[forms] Turnstile failed to load', error);
        });
    });
  }

  function getTurnstileToken(form) {
    const slot = form.querySelector('[data-turnstile]');
    if (!slot || !slot.dataset.widgetId || !window.turnstile) return '';
    try {
      return window.turnstile.getResponse(slot.dataset.widgetId) || '';
    } catch {
      return '';
    }
  }

  function resetTurnstile(form) {
    const slot = form.querySelector('[data-turnstile]');
    if (!slot || !slot.dataset.widgetId || !window.turnstile) return;
    try {
      window.turnstile.reset(slot.dataset.widgetId);
    } catch {
      /* widget may have been removed by navigation */
    }
  }

  function setStatus(form, message, state) {
    const status = form.querySelector('[data-status]');
    if (!status) return;
    status.textContent = message;
    status.dataset.state = state || '';
    status.classList.toggle('is-visible', Boolean(message));
  }

  function track(name, props) {
    if (typeof window.mhTrack === 'function') window.mhTrack(name, props);
  }

  async function handleSubmit(event) {
    const form = event.currentTarget;
    event.preventDefault();
    if (form.dataset.busy === 'true') return;

    const submit = form.querySelector('button[type="submit"]');
    const originalLabel = submit ? submit.textContent : '';
    const kind = form.dataset.form || 'form';
    const successMessage =
      form.dataset.success ||
      (kind === 'subscribe'
        ? 'Almost done — check your inbox for a confirmation email.'
        : 'Thanks — your message has been sent. I will reply personally.');

    form.dataset.busy = 'true';
    if (submit) {
      submit.disabled = true;
      submit.textContent = 'Sending…';
    }
    setStatus(form, '', '');

    track(kind === 'subscribe' ? 'Subscribe submit' : 'Contact form submit', { page: window.location.pathname });

    const data = Object.fromEntries(new FormData(form).entries());
    data.turnstileToken = getTurnstileToken(form);

    try {
      const response = await fetch(form.dataset.api || '/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(data)
      });

      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (response.ok && payload && payload.ok) {
        form.reset();
        resetTurnstile(form);
        setStatus(form, successMessage, 'success');
        track(kind === 'subscribe' ? 'Subscribe success' : 'Contact form success', { page: window.location.pathname });
      } else {
        const message =
          (payload && payload.error) ||
          'The form could not be sent right now. Please email matt@matthurley.dev directly.';
        setStatus(form, message, 'error');
        resetTurnstile(form);
        if (response.status === 400) track(kind === 'subscribe' ? 'Subscribe error' : 'Contact form error', { reason: 'validation' });
      }
    } catch (error) {
      setStatus(form, 'Network error. Please check your connection, or email matt@matthurley.dev directly.', 'error');
      resetTurnstile(form);
    } finally {
      form.dataset.busy = 'false';
      if (submit) {
        submit.disabled = false;
        submit.textContent = originalLabel;
      }
    }
  }

  function initForms() {
    document.querySelectorAll('form[data-form]').forEach((form) => {
      if (form.dataset.bound) return;
      form.dataset.bound = 'true';
      form.addEventListener('submit', handleSubmit);
      const submit = form.querySelector('button[type="submit"]');
      if (submit) submit.textContent = form.dataset.submitLabel || submit.textContent;
    });
    mountTurnstile(document);
  }

  document.addEventListener('astro:page-load', initForms);
  if (document.readyState !== 'loading') initForms();
  else document.addEventListener('DOMContentLoaded', initForms);
})();
