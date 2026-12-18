// Headless-Chrome layout regression check on the built site in dist/.
//
// Loads key pages at desktop, tablet, phone and small phone (320px) sizes in
// light and dark themes,
// then checks:
//   - the chosen theme is applied (data-theme)
//   - no page or visible element overflows the viewport sideways
//   - every visible image loads and keeps its natural aspect ratio
//     (images cropped on purpose with object-fit: cover/contain are skipped)
//   - the proof lightbox opens from a proof figure, shows the image with its
//     caption inside the viewport, and closes back to the trigger with focus
//   - the open menu (tablet and phone sizes, from the toggle) fits the viewport with
//     all its links and closes cleanly; on desktop the always-on nav bar is
//     checked instead
//   - the projects filter chips fit the viewport without overlap, and each
//     chip filters to the matching sections without sideways overflow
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
  { name: 'phone', width: 390, height: 844, mobile: true },
  { name: 'small', width: 320, height: 568, mobile: true }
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
// The header (and its menu) is shared by every page, so the open menu is
// checked once per size and theme on the home page.
const MENU_PAGE = '/';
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

function browserOverflow() {
  const doc = document.documentElement;
  const vw = doc.clientWidth;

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

  return overflow;
}

function browserPageAudit(tolerance) {
  const doc = document.documentElement;
  const vw = doc.clientWidth;
  const vh = window.innerHeight;

  // Images: visible images must load and keep their natural aspect ratio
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
    images,
    lightbox: {
      figures: document.querySelectorAll('.proof-figure img').length,
      triggers: document.querySelectorAll('.proof-zoom').length
    }
  };
}

// Open the tablet/phone menu from its toggle, or report the always-on desktop bar.
async function browserOpenMenu() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const toggle = document.getElementById('nav-toggle');
  const nav = document.getElementById('primary-nav');
  if (!toggle || !nav) return { mode: 'missing' };
  const toggleStyle = getComputedStyle(toggle);
  const toggleRect = toggle.getBoundingClientRect();
  const toggleVisible =
    toggleStyle.display !== 'none' && toggleStyle.visibility !== 'hidden' && toggleRect.width > 0 && toggleRect.height > 0;
  if (!toggleVisible) {
    // Wide layout: the navigation bar is always shown and there is no toggle.
    const navStyle = getComputedStyle(nav);
    const links = Array.from(nav.querySelectorAll('a'));
    return {
      mode: 'bar',
      visible: navStyle.display !== 'none' && navStyle.visibility !== 'hidden' && Number(navStyle.opacity) > 0,
      links: links.length,
      linksVisible:
        links.length > 0 &&
        links.every((a) => {
          const s = getComputedStyle(a);
          const r = a.getBoundingClientRect();
          return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0 && r.width > 0 && r.height > 0;
        })
    };
  }
  toggle.click();
  const settled = () => {
    if (!document.body.classList.contains('nav-open')) return false;
    const s = getComputedStyle(nav);
    if (s.display === 'none' || s.visibility !== 'visible' || Number(s.opacity) < 0.99) return false;
    return Array.from(nav.querySelectorAll('a')).every((a) => {
      const as = getComputedStyle(a);
      return as.display !== 'none' && as.visibility !== 'hidden' && Number(as.opacity) > 0.99;
    });
  };
  const deadline = performance.now() + 2500;
  while (performance.now() < deadline && !settled()) await sleep(40);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return { mode: 'toggle', opened: document.body.classList.contains('nav-open') };
}

function browserMenuState() {
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const toggle = document.getElementById('nav-toggle');
  const nav = document.getElementById('primary-nav');
  const navStyle = getComputedStyle(nav);
  const links = Array.from(nav.querySelectorAll('a')).map((a) => {
    const s = getComputedStyle(a);
    return {
      text: a.textContent.trim(),
      rect: rect(a),
      display: s.display,
      visibility: s.visibility,
      opacity: s.opacity
    };
  });
  return {
    viewport: { width: document.documentElement.clientWidth, height: window.innerHeight },
    bodyOpen: document.body.classList.contains('nav-open'),
    bodyLocked: document.body.classList.contains('nav-locked'),
    expanded: toggle.getAttribute('aria-expanded'),
    label: toggle.getAttribute('aria-label'),
    toggleRect: rect(toggle),
    nav: { rect: rect(nav), display: navStyle.display, visibility: navStyle.visibility, opacity: navStyle.opacity },
    links
  };
}

async function browserCloseMenu() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const toggle = document.getElementById('nav-toggle');
  const nav = document.getElementById('primary-nav');
  const isHidden = () => {
    const s = getComputedStyle(nav);
    return s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < 0.01;
  };
  if (document.body.classList.contains('nav-open')) {
    toggle.click();
    const deadline = performance.now() + 2000;
    while (performance.now() < deadline) {
      if (!document.body.classList.contains('nav-open') && !document.body.classList.contains('nav-locked') && isHidden()) break;
      await sleep(40);
    }
  }
  return {
    open: document.body.classList.contains('nav-open'),
    locked: document.body.classList.contains('nav-locked'),
    expanded: toggle.getAttribute('aria-expanded'),
    label: toggle.getAttribute('aria-label'),
    hidden: isHidden()
  };
}

function browserChipList() {
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const chips = Array.from(document.querySelectorAll('.chip[data-chip]'));
  return {
    viewport: { width: document.documentElement.clientWidth },
    row: rect(document.querySelector('.chip-row')),
    input: rect(document.getElementById('project-filter')),
    clear: rect(document.getElementById('clear-project-filter')),
    chips: chips.map((chip) => {
      const s = getComputedStyle(chip);
      return {
        key: chip.getAttribute('data-chip'),
        label: chip.textContent.trim(),
        pressed: chip.getAttribute('aria-pressed'),
        rect: rect(chip),
        visible: s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0
      };
    })
  };
}

// Press a projects filter chip, then report chip layout, selection state and the
// sections and spotlight cards that remain visible.
async function browserClickChip(key) {
  const chips = Array.from(document.querySelectorAll('.chip[data-chip]'));
  const target = chips.find((chip) => chip.getAttribute('data-chip') === key);
  if (!target) return { error: `chip "${key}" not found` };
  target.click();
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const sections = Array.from(document.querySelectorAll('.project-grid')).map((section) => ({
    id: section.id || '(unnamed)',
    categories: (section.getAttribute('data-category') || '').split(/\s+/).filter(Boolean),
    visible: section.getClientRects().length > 0,
    parentVisible: (() => {
      const group = section.closest('.section');
      return group ? group.getClientRects().length > 0 : true;
    })()
  }));
  const spotlights = Array.from(document.querySelectorAll('.spotlight-project')).map((item) => ({
    name: ((item.querySelector('h3') || item).textContent || '').trim(),
    categories: (item.getAttribute('data-category') || '').split(/\s+/).filter(Boolean),
    visible: item.getClientRects().length > 0
  }));
  const alsoShipped = document.getElementById('also-shipped');
  const empty = document.getElementById('project-filter-empty');
  return {
    viewport: { width: document.documentElement.clientWidth },
    row: rect(document.querySelector('.chip-row')),
    input: rect(document.getElementById('project-filter')),
    clear: rect(document.getElementById('clear-project-filter')),
    chips: chips.map((chip) => {
      const s = getComputedStyle(chip);
      return {
        key: chip.getAttribute('data-chip'),
        label: chip.textContent.trim(),
        pressed: chip.getAttribute('aria-pressed'),
        rect: rect(chip),
        visible: s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0
      };
    }),
    sections,
    spotlights,
    alsoShippedVisible: Boolean(alsoShipped && alsoShipped.getClientRects().length > 0),
    emptyShown: Boolean(empty && empty.classList.contains('show')),
    emptyVisible: Boolean(empty && empty.getClientRects().length > 0)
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

  const rectText = (r) =>
    r ? `${Math.round(r.left)},${Math.round(r.top)} to ${Math.round(r.right)},${Math.round(r.bottom)}` : 'no box';

  const addOverflowProblems = (overflow, prefix, problems) => {
    if (overflow.page) {
      problems.push(`${prefix}overflow: page is ${overflow.page.scrollWidth}px wide in a ${overflow.page.clientWidth}px viewport`);
    }
    for (const item of overflow.elements) {
      problems.push(`${prefix}overflow: <${item.el}> spans ${item.left}..${item.right}px of a ${item.vw}px viewport`);
    }
  };

  const checkMenu = async (problems) => {
    const before = problems.length;
    const open = await evaluate(`(${browserOpenMenu.toString()})()`);
    if (open.mode === 'missing') {
      problems.push('menu: navigation bar or menu toggle is missing');
      return 'failed';
    }
    if (open.mode === 'bar') {
      if (!open.visible) problems.push('menu: desktop navigation bar is hidden');
      if (!open.linksVisible) problems.push('menu: desktop navigation links are hidden');
      return problems.length > before ? 'failed' : 'bar';
    }
    if (!open.opened) {
      problems.push('menu: menu did not open from the toggle');
      return 'failed';
    }
    const state = await evaluate(`(${browserMenuState.toString()})()`);
    const vw = state.viewport.width;
    const vh = state.viewport.height;
    const inView = (r) => r && r.width > 0 && r.height > 0 && r.left >= -1 && r.top >= -1 && r.right <= vw + 1 && r.bottom <= vh + 1;
    if (!state.bodyOpen) problems.push('menu: body.nav-open is missing while open');
    if (!state.bodyLocked) problems.push('menu: body.nav-locked is missing while open');
    if (state.expanded !== 'true') problems.push(`menu: toggle aria-expanded is "${state.expanded}", expected "true"`);
    if (state.label !== 'Close menu') problems.push(`menu: toggle label is "${state.label}", expected "Close menu"`);
    if (state.nav.display === 'none' || state.nav.visibility !== 'visible' || Number(state.nav.opacity) < 0.99) {
      problems.push(`menu: panel is not fully visible (visibility ${state.nav.visibility}, opacity ${state.nav.opacity})`);
    }
    if (!inView(state.nav.rect)) problems.push(`menu: panel spans ${rectText(state.nav.rect)} outside the ${vw}x${vh} viewport`);
    if (!inView(state.toggleRect)) problems.push(`menu: toggle button spans ${rectText(state.toggleRect)} outside the ${vw}x${vh} viewport`);
    if (!state.links.length) problems.push('menu: no navigation links found');
    for (const link of state.links) {
      if (link.display === 'none' || link.visibility === 'hidden' || Number(link.opacity) < 0.99) {
        problems.push(`menu: link "${link.text}" is not fully visible`);
        continue;
      }
      if (!inView(link.rect)) {
        problems.push(`menu: link "${link.text}" spans ${rectText(link.rect)} outside the ${vw}x${vh} viewport`);
      } else if (
        state.nav.rect &&
        (link.rect.left < state.nav.rect.left - 1 ||
          link.rect.right > state.nav.rect.right + 1 ||
          link.rect.top < state.nav.rect.top - 1 ||
          link.rect.bottom > state.nav.rect.bottom + 1)
      ) {
        problems.push(`menu: link "${link.text}" spills outside the menu panel`);
      }
    }
    const overflow = await evaluate(`(${browserOverflow.toString()})()`);
    addOverflowProblems(overflow, 'menu open: ', problems);
    const closed = await evaluate(`(${browserCloseMenu.toString()})()`);
    if (closed.open) problems.push('menu: menu did not close from the toggle');
    if (closed.locked) problems.push('menu: body.nav-locked stayed after close');
    if (closed.expanded !== 'false') problems.push(`menu: toggle aria-expanded is "${closed.expanded}" after close`);
    if (closed.label !== 'Open menu') problems.push(`menu: toggle label is "${closed.label}" after close`);
    if (!closed.hidden) problems.push('menu: panel stayed visible after close');
    return problems.length > before ? 'failed' : 'ok';
  };

  const checkChipLayout = (list, prefix, problems) => {
    const vw = list.viewport.width;
    if (!list.row || list.row.width <= 0 || list.row.height <= 0) {
      problems.push(`${prefix}: chip row is missing or has no size`);
    } else if (list.row.left < -1 || list.row.right > vw + 1) {
      problems.push(`${prefix}: chip row spans ${rectText(list.row)} outside the ${vw}px viewport`);
    }
    if (!list.input || list.input.width <= 0 || list.input.left < -1 || list.input.right > vw + 1) {
      problems.push(`${prefix}: filter search box is outside the ${vw}px viewport`);
    }
    if (!list.clear || list.clear.width <= 0 || list.clear.left < -1 || list.clear.right > vw + 1) {
      problems.push(`${prefix}: Clear button is outside the ${vw}px viewport`);
    }
    for (const chip of list.chips) {
      if (!chip.label) problems.push(`${prefix}: chip "${chip.key}" has no label`);
      if (!chip.visible || !chip.rect || chip.rect.width <= 0 || chip.rect.height <= 0) {
        problems.push(`${prefix}: chip "${chip.key}" is hidden or has no size`);
        continue;
      }
      if (chip.rect.left < -1 || chip.rect.right > vw + 1) {
        problems.push(`${prefix}: chip "${chip.key}" spans ${rectText(chip.rect)} outside the ${vw}px viewport`);
      }
      if (
        list.row &&
        (chip.rect.left < list.row.left - 1 ||
          chip.rect.right > list.row.right + 1 ||
          chip.rect.top < list.row.top - 1 ||
          chip.rect.bottom > list.row.bottom + 1)
      ) {
        problems.push(`${prefix}: chip "${chip.key}" spills outside the chip row`);
      }
    }
    for (let i = 0; i < list.chips.length; i++) {
      const a = list.chips[i].rect;
      if (!a || a.width <= 0 || a.height <= 0) continue;
      for (let j = i + 1; j < list.chips.length; j++) {
        const b = list.chips[j].rect;
        if (!b || b.width <= 0 || b.height <= 0) continue;
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 1 && overlapY > 1) {
          problems.push(`${prefix}: chips "${list.chips[i].key}" and "${list.chips[j].key}" overlap`);
        }
      }
    }
  };

  const verifyChipState = (state, key, prefix, problems) => {
    if (state.error) {
      problems.push(`${prefix}: ${state.error}`);
      return;
    }
    checkChipLayout(state, prefix, problems);
    for (const chip of state.chips) {
      const expected = chip.key === key ? 'true' : 'false';
      if (chip.pressed !== expected) {
        problems.push(`${prefix}: chip "${chip.key}" has aria-pressed="${chip.pressed}", expected "${expected}"`);
      }
    }
    const visibleSections = state.sections.filter((section) => section.visible);
    const visibleSpotlights = state.spotlights.filter((item) => item.visible);
    if (!visibleSections.length && !visibleSpotlights.length) {
      problems.push(`${prefix}: chip "${key}" shows no projects`);
    }
    for (const section of state.sections) {
      const shouldShow = key === 'all' || section.categories.includes(key);
      if (section.visible !== shouldShow) {
        problems.push(
          `${prefix}: section "${section.id}" (${section.categories.join(' ') || 'no category'}) is ${section.visible ? 'shown' : 'hidden'} with chip "${key}"`
        );
      }
      if (section.visible && !section.parentVisible) {
        problems.push(`${prefix}: section "${section.id}" is shown inside a hidden group`);
      }
    }
    for (const item of state.spotlights) {
      const shouldShow = key === 'all' || item.categories.includes(key);
      if (item.visible !== shouldShow) {
        problems.push(
          `${prefix}: spotlight "${item.name}" (${item.categories.join(' ') || 'no category'}) is ${item.visible ? 'shown' : 'hidden'} with chip "${key}"`
        );
      }
    }
    const shouldShowSpotlightSection = visibleSpotlights.length > 0;
    if (state.alsoShippedVisible !== shouldShowSpotlightSection) {
      problems.push(
        `${prefix}: "Also shipped" section is ${state.alsoShippedVisible ? 'shown' : 'hidden'} with ${visibleSpotlights.length} matching spotlight(s)`
      );
    }
    const shownCount = visibleSections.length + visibleSpotlights.length;
    const shouldShowEmpty = shownCount === 0;
    if (state.emptyShown !== shouldShowEmpty) {
      problems.push(`${prefix}: empty-state message is ${state.emptyShown ? 'shown' : 'hidden'} with ${shownCount} visible project(s)`);
    }
    if (state.emptyVisible !== state.emptyShown) {
      problems.push(`${prefix}: empty-state message visibility does not match its .show class`);
    }
  };

  const checkChips = async (expectChips, problems) => {
    const list = await evaluate(`(${browserChipList.toString()})()`);
    if (!list.chips.length) {
      if (!expectChips) return '-';
      problems.push('chips: filter chips not found on the projects page');
      return 'failed';
    }
    const before = problems.length;
    const keys = list.chips.map((chip) => chip.key);
    for (const chip of list.chips) {
      const expected = chip.key === 'all' ? 'true' : 'false';
      if (chip.pressed !== expected) {
        problems.push(`chips: chip "${chip.key}" has aria-pressed="${chip.pressed}" before any click`);
      }
    }
    checkChipLayout(list, 'chips', problems);
    // Press every chip, then finish with "All work" to prove it restores the full list.
    const order = [...keys.filter((key) => key !== 'all'), ...keys.filter((key) => key === 'all')];
    for (const key of order) {
      const prefix = `chips [${key}]`;
      const state = await evaluate(`(${browserClickChip.toString()})(${JSON.stringify(key)})`);
      verifyChipState(state, key, prefix, problems);
      const overflow = await evaluate(`(${browserOverflow.toString()})()`);
      addOverflowProblems(overflow, `${prefix}: `, problems);
    }
    return problems.length > before ? 'failed' : `ok (${keys.length})`;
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

          const overflow = await evaluate(`(${browserOverflow.toString()})()`);
          const audit = await evaluate(`(${browserPageAudit.toString()})(${IMAGE_TOLERANCE})`);
          if (audit.theme !== theme) {
            problems.push(`theme: expected "${theme}", page has "${audit.theme}"`);
          }
          addOverflowProblems(overflow, '', problems);
          for (const issue of audit.images.issues) {
            if (issue.type === 'not loaded') problems.push(`image not loaded: ${issue.src}`);
            else problems.push(`image distorted: ${issue.src} shown ${issue.rendered}, natural ${issue.natural} (${issue.percent}% off)`);
          }
          const lightbox = await checkLightbox(problems);
          const menu = pagePath === MENU_PAGE ? await checkMenu(problems) : '-';
          const chips = await checkChips(pagePath === '/projects/', problems);
          const overflowCount = overflow.elements.length + (overflow.page ? 1 : 0);
          const row = `${pagePath}  ${viewport.name} ${viewport.width}x${viewport.height} ${theme}  images ${audit.images.checked}  overflow ${overflowCount}  lightbox ${lightbox}  menu ${menu}  chips ${chips}`;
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
