// Headless-Chrome layout regression check on the built site in dist/.
//
// Loads key pages at desktop, tablet and phone sizes in light and dark themes,
// then checks:
//   - the chosen theme is applied (data-theme)
//   - no page or visible element overflows the viewport sideways
//   - every visible image loads and keeps its natural aspect ratio
//     (images cropped on purpose with object-fit: cover/contain are skipped)
//   - the proof lightbox opens from a proof figure, shows the image with its
//     caption inside the viewport, and closes back to the trigger with focus
//
// Run: npm run check:layout
// Needs Chrome, Chromium or Edge. Override the browser with CHROME_PATH.
// Set CHECK_URL=http://127.0.0.1:4321 to test a server that is already running
// instead of starting `astro preview` on dist/.
// No dependencies — starts a preview server, drives Chrome over the DevTools
// protocol with built-in WebSocket/fetch, and stops both when done.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

const VIEWPORTS = [
  { name: 'desktop', width: 1366, height: 900, mobile: false },
  { name: 'tablet', width: 768, height: 1024, mobile: false },
  { name: 'phone', width: 390, height: 844, mobile: true }
];
const THEMES = ['light', 'dark'];
const PAGES = [
  '/',
  '/projects/',
  '/projects/rigmateau/',
  '/capabilities/',
  '/about/',
  '/writing/',
  '/writing/offline-first-education-tools/',
  '/contact/',
  '/now/'
];
const IMAGE_TOLERANCE = 0.02; // 2% relative gap allowed between natural and shown ratio

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------- Browser and server helpers ----------

function findChrome() {
  const candidates = [];
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  if (process.platform === 'win32') {
    const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA;
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ...(local ? [path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium'
    );
    for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
      const which = spawnSync('which', [name], { encoding: 'utf8' });
      if (which.status === 0 && which.stdout.trim()) candidates.push(which.stdout.trim());
    }
  }
  return candidates.find((candidate) => candidate && fs.existsSync(candidate));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function stopProcessTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  }
}

function removeDir(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    /* best effort cleanup */
  }
}

async function startPreview() {
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    throw new Error('dist/ not found — run npm run build first.');
  }
  const astroBin = path.join(root, 'node_modules', 'astro', 'astro.js');
  if (!fs.existsSync(astroBin)) {
    throw new Error('Astro is not installed — run npm install first.');
  }
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(
    process.execPath,
    [astroBin, 'preview', '--host', '127.0.0.1', '--port', String(port)],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  );
  let log = '';
  const capture = (chunk) => {
    log = (log + chunk).slice(-2000);
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`preview server exited early:\n${log.trim()}`);
    }
    try {
      const res = await fetch(`${base}/`, { signal: AbortSignal.timeout(1000) });
      await res.body?.cancel();
      if (res.ok) return { base, child };
    } catch {
      /* not listening yet */
    }
    await sleep(150);
  }
  stopProcessTree(child);
  throw new Error(`preview server did not start in 30s:\n${log.trim()}`);
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    ws.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!message.id || !this.pending.has(message.id)) return;
      const { resolve, reject, timer } = this.pending.get(message.id);
      this.pending.delete(message.id);
      clearTimeout(timer);
      if (message.error) reject(new Error(`${message.error.message} (${message.error.code})`));
      else resolve(message.result);
    });
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error('DevTools connection closed'));
      }
      this.pending.clear();
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('DevTools WebSocket open timed out')), 10000);
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('DevTools WebSocket failed to open'));
        },
        { once: true }
      );
    });
    return new Cdp(ws);
  }

  send(method, params = {}, sessionId, timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new Error('DevTools connection closed'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const message = { id, method, params };
      if (sessionId) message.sessionId = sessionId;
      this.ws.send(JSON.stringify(message));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

async function launchChrome(chromePath) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mh-layout-'));
  const port = await freePort();
  const child = spawn(
    chromePath,
    [
      '--headless',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-component-update',
      '--disable-sync',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--hide-crash-restore-bubble',
      '--mute-audio',
      '--no-sandbox',
      '--window-size=1366,900',
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-1000);
  });

  try {
    let wsUrl = null;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`Chrome exited before DevTools was ready (code ${child.exitCode}): ${stderr.trim()}`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) });
        if (res.ok) {
          const info = await res.json();
          if (info.webSocketDebuggerUrl) {
            wsUrl = info.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        /* not listening yet */
      }
      await sleep(150);
    }
    if (!wsUrl) throw new Error(`Chrome DevTools endpoint did not start in 20s: ${stderr.trim()}`);

    const cdp = await Cdp.connect(wsUrl);
    try {
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      await cdp.send('Page.enable', {}, sessionId);
      await cdp.send('Runtime.enable', {}, sessionId);
      await cdp.send('Network.enable', {}, sessionId);
      // Visit every page fresh from the preview server, never from the service worker cache.
      await cdp.send('Network.setBypassServiceWorker', { bypass: true }, sessionId).catch(() => {});
      return { cdp, sessionId, child, profileDir };
    } catch (error) {
      cdp.close();
      throw error;
    }
  } catch (error) {
    stopProcessTree(child);
    removeDir(profileDir);
    throw error;
  }
}

// ---------- Page-side checks (run inside Chrome) ----------

async function browserScrollAndLoad() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const doc = document.documentElement;
  const step = Math.max(200, Math.floor(window.innerHeight * 0.85));
  for (let y = 0; y < doc.scrollHeight; y += step) {
    window.scrollTo({ top: y, left: 0, behavior: 'instant' });
    await sleep(45);
  }
  window.scrollTo({ top: doc.scrollHeight, left: 0, behavior: 'instant' });
  await sleep(60);
  const deadline = performance.now() + 8000;
  while (performance.now() < deadline) {
    const pending = Array.from(document.images).filter((img) => img.getAttribute('src') && !img.complete);
    if (!pending.length) break;
    await sleep(50);
  }
  try {
    await document.fonts.ready;
  } catch {
    /* fonts API unavailable */
  }
  window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await sleep(40);
  return { height: document.documentElement.scrollHeight, images: document.images.length };
}

function browserAudit(tolerance) {
  const doc = document.documentElement;
  const vw = doc.clientWidth;
  const vh = window.innerHeight;

  const describe = (el) => {
    let text = el.tagName.toLowerCase();
    if (el.id) text += `#${el.id}`;
    const cls = (typeof el.className === 'string' ? el.className : '')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2);
    if (cls.length) text += `.${cls.join('.')}`;
    return text;
  };

  // An element inside a clipped ancestor cannot show past the viewport edge;
  // the ancestor itself is measured on its own.
  const isClipped = (el) => {
    for (let parent = el.parentElement; parent && parent !== document.body && parent !== doc; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflowX !== 'visible') return true;
    }
    return false;
  };

  // 1. Horizontal overflow: the page, then visible elements past either edge.
  const overflow = { page: null, elements: [] };
  if (doc.scrollWidth > vw + 1) {
    overflow.page = { scrollWidth: doc.scrollWidth, clientWidth: vw };
  }
  for (const el of document.querySelectorAll('body *')) {
    // Only HTML elements; inline SVG shapes are sized by their own viewBox.
    if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue;
    // Off-screen on purpose: ticker strip is clipped by .marquee, skip link and
    // honeypot field sit outside the viewport until needed.
    if (el.closest('.marquee, .skip-link, .hp-field')) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (rect.right <= vw + 1 && rect.left >= -1) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') continue;
    if (isClipped(el)) continue;
    overflow.elements.push({
      el: describe(el),
      left: Math.round(rect.left),
      right: Math.round(rect.right),
      vw
    });
    if (overflow.elements.length >= 6) break;
  }

  // 2. Images: visible images must load and keep their natural aspect ratio
  // unless object-fit crops them on purpose (cover / contain / scale-down).
  const images = { checked: 0, issues: [] };
  for (const img of document.images) {
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const style = getComputedStyle(img);
    if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') continue;
    const src = img.currentSrc || img.src || '(no src)';
    images.checked += 1;
    if (!img.complete || img.naturalWidth === 0) {
      images.issues.push({ type: 'not loaded', src });
      continue;
    }
    const fit = style.objectFit || 'fill';
    if (fit !== 'fill') continue;
    const natural = img.naturalWidth / img.naturalHeight;
    const shown = rect.width / rect.height;
    const gap = Math.abs(shown / natural - 1);
    if (gap > tolerance) {
      images.issues.push({
        type: 'distorted',
        src,
        natural: `${img.naturalWidth}x${img.naturalHeight}`,
        rendered: `${Math.round(rect.width)}x${Math.round(rect.height)}`,
        percent: Math.round(gap * 100)
      });
    }
  }

  return {
    theme: doc.getAttribute('data-theme'),
    viewport: { width: vw, height: vh },
    overflow,
    images,
    lightbox: {
      figures: document.querySelectorAll('.proof-figure img').length,
      triggers: document.querySelectorAll('.proof-zoom').length
    }
  };
}

async function browserOpenLightbox() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const trigger =
    Array.from(document.querySelectorAll('.proof-zoom')).find((btn) => {
      const img = btn.querySelector('img');
      return img && img.complete && img.naturalWidth > 0;
    }) || document.querySelector('.proof-zoom');
  if (!trigger) return { opened: false, reason: 'no zoom trigger' };
  window.__layoutTrigger = trigger;
  trigger.click();
  const deadline = performance.now() + 4000;
  let dialog = null;
  let image = null;
  let opened = false;
  do {
    dialog = document.getElementById('proof-lightbox');
    image = dialog ? dialog.querySelector('.lightbox-img') : null;
    opened = Boolean(dialog && dialog.open);
    if (opened && image && image.complete && image.naturalWidth > 0) break;
    await sleep(40);
  } while (performance.now() < deadline);
  return { opened };
}

function browserLightboxState() {
  const dialog = document.getElementById('proof-lightbox');
  const close = dialog ? dialog.querySelector('.lightbox-close') : null;
  const image = dialog ? dialog.querySelector('.lightbox-img') : null;
  const caption = dialog ? dialog.querySelector('.lightbox-caption') : null;
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const triggerImg = window.__layoutTrigger ? window.__layoutTrigger.querySelector('img') : null;
  return {
    open: Boolean(dialog && dialog.open),
    viewport: { width: document.documentElement.clientWidth, height: window.innerHeight },
    dialog: rect(dialog),
    image: image
      ? {
          rect: rect(image),
          complete: image.complete,
          naturalWidth: image.naturalWidth,
          naturalHeight: image.naturalHeight,
          fit: getComputedStyle(image).objectFit || 'fill',
          src: image.currentSrc || image.src || '',
          expected: triggerImg ? triggerImg.currentSrc || triggerImg.src || '' : ''
        }
      : null,
    caption: caption ? { hidden: caption.hidden, text: caption.textContent.replace(/\s+/g, ' ').trim() } : null,
    closeFocused: Boolean(close && document.activeElement === close),
    htmlFlag: document.documentElement.classList.contains('lightbox-open')
  };
}

async function browserCloseLightbox() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const dialog = document.getElementById('proof-lightbox');
  const close = dialog ? dialog.querySelector('.lightbox-close') : null;
  if (close) close.click();
  else if (dialog && dialog.open) dialog.close();
  const deadline = performance.now() + 3000;
  while (dialog && dialog.open && performance.now() < deadline) await sleep(40);
  await sleep(60);
  return {
    open: Boolean(dialog && dialog.open),
    htmlFlag: document.documentElement.classList.contains('lightbox-open'),
    focusReturned: Boolean(window.__layoutTrigger && document.activeElement === window.__layoutTrigger)
  };
}

// ---------- Main ----------

const failures = [];
let preview = null;
let chrome = null;

function cleanup() {
  if (chrome) {
    chrome.cdp.close();
    stopProcessTree(chrome.child);
    removeDir(chrome.profileDir);
    chrome = null;
  }
  if (preview) {
    stopProcessTree(preview.child);
    preview = null;
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    cleanup();
    process.exit(130);
  });
}

async function main() {
  const chromePath = findChrome();
  if (!chromePath) {
    throw new Error('Chrome, Chromium or Edge not found. Install one or set CHROME_PATH.');
  }
  if (!process.env.CHECK_URL && !fs.existsSync(path.join(dist, 'index.html'))) {
    throw new Error('dist/ not found — run npm run build first.');
  }

  preview = process.env.CHECK_URL ? { base: process.env.CHECK_URL.replace(/\/+$/, ''), child: null } : await startPreview();
  const base = preview.base;
  console.log(`[layout] checking ${base} with headless Chrome (${chromePath})`);
  console.log(`[layout] ${PAGES.length} pages x ${VIEWPORTS.length} viewports x ${THEMES.length} themes`);

  chrome = await launchChrome(chromePath);
  const cdp = chrome.cdp;
  const sessionId = chrome.sessionId;

  const evaluate = async (expression, { awaitPromise = true, timeoutMs = 20000 } = {}) => {
    const result = await cdp.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, sessionId, timeoutMs);
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'evaluation failed';
      throw new Error(detail.split('\n')[0]);
    }
    return result.result?.value;
  };

  const waitFor = async (expression, timeoutMs, label) => {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        if (await evaluate(expression, { awaitPromise: false, timeoutMs: 3000 })) return;
        lastError = null;
      } catch (error) {
        lastError = error; // e.g. the page was still swapping documents
      }
      await sleep(60);
    }
    throw new Error(`${label} timed out${lastError ? ` (${lastError.message})` : ''}`);
  };

  const waitForLightboxInit = async () => {
    const deadline = Date.now() + 1500;
    let counts = { figures: 0, triggers: 0 };
    do {
      counts = await evaluate(
        `(() => ({ figures: document.querySelectorAll('.proof-figure img').length, triggers: document.querySelectorAll('.proof-zoom').length }))()`
      );
      if (!counts.figures || counts.triggers === counts.figures) return counts;
      await sleep(60);
    } while (Date.now() < deadline);
    return counts;
  };

  const checkLightbox = async (problems) => {
    const init = await waitForLightboxInit();
    if (!init.figures) return '-';
    if (init.triggers !== init.figures) {
      problems.push(`lightbox: ${init.triggers} of ${init.figures} proof figures have a zoom button`);
      return `missing (${init.triggers}/${init.figures})`;
    }
    const openResult = await evaluate(`(${browserOpenLightbox.toString()})()`);
    if (!openResult.opened) {
      problems.push(`lightbox: dialog did not open with a loaded image${openResult.reason ? ` (${openResult.reason})` : ''}`);
      await evaluate(`(${browserCloseLightbox.toString()})()`).catch(() => {});
      return 'failed';
    }
    const state = await evaluate(`(${browserLightboxState.toString()})()`);
    const vw = state.viewport.width;
    const vh = state.viewport.height;
    const inView = (r) => r && r.width > 0 && r.height > 0 && r.left >= -1 && r.top >= -1 && r.right <= vw + 1 && r.bottom <= vh + 1;
    if (state.htmlFlag !== true) problems.push('lightbox: html.lightbox-open flag missing while open');
    if (!inView(state.dialog)) problems.push(`lightbox: dialog box ${state.dialog ? `${Math.round(state.dialog.left)},${Math.round(state.dialog.top)} to ${Math.round(state.dialog.right)},${Math.round(state.dialog.bottom)}` : 'missing'} is outside the ${vw}x${vh} viewport`);
    if (state.closeFocused !== true) problems.push('lightbox: Close button does not take focus when the dialog opens');
    if (!state.image) {
      problems.push('lightbox: image element missing');
    } else {
      const img = state.image;
      if (!img.complete || img.naturalWidth === 0) {
        problems.push('lightbox: enlarged image did not load');
      } else {
        if (!img.src || img.src !== img.expected) problems.push('lightbox: enlarged image source does not match the clicked figure');
        if (!inView(img.rect)) problems.push(`lightbox: image ${Math.round(img.rect.width)}x${Math.round(img.rect.height)} spills outside the ${vw}x${vh} viewport`);
        if (img.fit === 'fill' && img.rect.height > 0) {
          const shown = img.rect.width / img.rect.height;
          const natural = img.naturalWidth / img.naturalHeight;
          const gap = Math.abs(shown / natural - 1);
          if (gap > IMAGE_TOLERANCE) {
            problems.push(`lightbox: image is distorted (shown ${Math.round(img.rect.width)}x${Math.round(img.rect.height)}, natural ${img.naturalWidth}x${img.naturalHeight})`);
          }
        }
      }
    }
    if (!state.caption || state.caption.hidden || !state.caption.text) problems.push('lightbox: caption is missing or hidden');
    const closed = await evaluate(`(${browserCloseLightbox.toString()})()`);
    if (closed.open) problems.push('lightbox: dialog did not close from the Close button');
    if (closed.htmlFlag) problems.push('lightbox: html.lightbox-open flag stayed after close');
    if (!closed.focusReturned) problems.push('lightbox: focus did not return to the zoom button after close');
    return 'ok';
  };

  for (const theme of THEMES) {
    for (const viewport of VIEWPORTS) {
      for (const pagePath of PAGES) {
        const url = `${base}${pagePath}`;
        const label = `${pagePath} [${viewport.width}x${viewport.height} ${theme}]`;
        const problems = [];
        let line = null;
        try {
          await cdp.send(
            'Emulation.setDeviceMetricsOverride',
            { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: viewport.mobile },
            sessionId
          );
          await cdp.send(
            'Emulation.setEmulatedMedia',
            {
              media: 'screen',
              features: [
                { name: 'prefers-color-scheme', value: theme },
                { name: 'prefers-reduced-motion', value: 'no-preference' }
              ]
            },
            sessionId
          );
          const nav = await cdp.send('Page.navigate', { url }, sessionId);
          if (nav.errorText) throw new Error(`navigation failed: ${nav.errorText}`);
          const expectedPath = new URL(url).pathname;
          await waitFor(`document.readyState === 'complete' && location.pathname === ${JSON.stringify(expectedPath)}`, 15000, 'page load');
          await evaluate(`(${browserScrollAndLoad.toString()})()`, { timeoutMs: 30000 });

          const audit = await evaluate(`(${browserAudit.toString()})(${IMAGE_TOLERANCE})`);
          if (audit.theme !== theme) {
            problems.push(`theme: expected "${theme}", page has "${audit.theme}"`);
          }
          if (audit.overflow.page) {
            problems.push(`overflow: page is ${audit.overflow.page.scrollWidth}px wide in a ${audit.overflow.page.clientWidth}px viewport`);
          }
          for (const item of audit.overflow.elements) {
            problems.push(`overflow: <${item.el}> spans ${item.left}..${item.right}px of a ${item.vw}px viewport`);
          }
          for (const issue of audit.images.issues) {
            if (issue.type === 'not loaded') problems.push(`image not loaded: ${issue.src}`);
            else problems.push(`image distorted: ${issue.src} shown ${issue.rendered}, natural ${issue.natural} (${issue.percent}% off)`);
          }
          const lightbox = await checkLightbox(problems);
          const row = `${pagePath}  ${viewport.name} ${viewport.width}x${viewport.height} ${theme}  images ${audit.images.checked}  overflow ${audit.overflow.elements.length + (audit.overflow.page ? 1 : 0)}  lightbox ${lightbox}`;
          line = problems.length
            ? `  FAIL ${row}`
            : `  ok   ${row}`;
          if (problems.length) {
            failures.push(...problems.map((problem) => `${label} ${problem}`));
            console.log(line);
            for (const problem of problems) console.log(`       ${problem}`);
          } else {
            console.log(line);
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          failures.push(`${label} check failed: ${message}`);
          console.log(`  FAIL ${label} check failed: ${message}`);
        }
      }
    }
  }

  const combos = PAGES.length * VIEWPORTS.length * THEMES.length;
  console.log(`[layout] ${combos} page checks, ${failures.length} failure(s)`);
  if (failures.length) {
    console.error('[layout] FAILED');
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log('[layout] OK');
}

try {
  await main();
} catch (error) {
  console.error(`[layout] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  cleanup();
}
