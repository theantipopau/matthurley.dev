// Checks the built site in dist/ for broken internal links, missing assets,
// sitemap/RSS targets, and dead outbound links.
//
// Run: npm run check:links
// Flags: --internal-only   skip outbound HTTP checks
//        --verbose         print every external URL status

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const args = new Set(process.argv.slice(2));
const internalOnly = args.has('--internal-only');
const verbose = args.has('--verbose');

if (!fs.existsSync(dist)) {
  console.error('[links] dist/ not found — run npm run build first.');
  process.exit(1);
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const allFiles = walk(dist);
const htmlFiles = allFiles.filter((file) => file.endsWith('.html'));

const skipProtocols = /^(mailto:|tel:|javascript:|data:|blob:|sms:|#)/i;

function resolveInternal(pageFile, href) {
  const clean = href.split('#')[0].split('?')[0];
  if (!clean) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    decoded = clean;
  }
  let target;
  if (decoded.startsWith('/')) {
    target = path.join(dist, decoded);
  } else {
    target = path.resolve(path.dirname(pageFile), decoded);
  }
  if (!target.startsWith(dist)) return { escapes: true, target };
  return { target };
}

function targetExists(target) {
  try {
    const stat = fs.statSync(target);
    if (stat.isFile()) return true;
    if (stat.isDirectory() && fs.existsSync(path.join(target, 'index.html'))) return true;
    return false;
  } catch {
    return fs.existsSync(`${target}.html`);
  }
}

function isExternal(href) {
  if (!/^https?:\/\//i.test(href)) return false;
  try {
    return new URL(href).hostname.replace(/^www\./, '') !== 'matthurley.dev';
  } catch {
    return false;
  }
}

const brokenInternal = new Map();
const externalLinks = new Map(); // url -> Set(pages)
let internalChecked = 0;

function addBroken(href, page, reason) {
  const key = `${href} :: ${reason}`;
  if (!brokenInternal.has(key)) brokenInternal.set(key, new Set());
  brokenInternal.get(key).add(path.relative(dist, page));
}

for (const file of htmlFiles) {
  const html = fs.readFileSync(file, 'utf8');

  // All href/src attributes (links, styles, scripts, images, preloads).
  for (const match of html.matchAll(/\b(?:href|src)=["']([^"']+)["']/g)) {
    const raw = match[1].trim();
    if (!raw || skipProtocols.test(raw) || raw.startsWith('//')) continue;
    if (/^https?:\/\//i.test(raw)) continue;
    if (raw.startsWith('/api/')) continue;
    const resolved = resolveInternal(file, raw);
    if (!resolved) continue;
    internalChecked += 1;
    if (resolved.escapes) {
      addBroken(raw, file, 'path escapes dist');
      continue;
    }
    if (!targetExists(resolved.target)) {
      addBroken(raw, file, 'target not found');
    }
  }

  // Same-page anchors.
  for (const match of html.matchAll(/<a\b[^>]*\bhref="#([^"]+)"/g)) {
    const id = match[1];
    if (!html.includes(`id="${id}"`) && !html.includes(`id='${id}'`)) {
      addBroken(`#${id}`, file, 'anchor id not found');
    }
  }

  // Outbound links in anchors.
  for (const match of html.matchAll(/<a\b[^>]*\bhref=["'](https?:\/\/[^"']+)["']/g)) {
    const href = match[1].replace(/&amp;/g, '&');
    if (!isExternal(href)) continue;
    const clean = href.split('#')[0];
    if (!externalLinks.has(clean)) externalLinks.set(clean, new Set());
    externalLinks.get(clean).add(path.relative(dist, file));
  }
}

// sitemap.xml URLs must point at a built page.
const sitemapFile = path.join(dist, 'sitemap.xml');
if (!fs.existsSync(sitemapFile)) {
  addBroken('/sitemap.xml', sitemapFile, 'sitemap missing');
} else {
  const sitemap = fs.readFileSync(sitemapFile, 'utf8');
  for (const match of sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const url = match[1].trim();
    try {
      const parsed = new URL(url);
      if (parsed.hostname.replace(/^www\./, '') !== 'matthurley.dev') continue;
      internalChecked += 1;
      if (!targetExists(path.join(dist, decodeURIComponent(parsed.pathname)))) {
        addBroken(parsed.pathname, sitemapFile, 'sitemap URL has no built page');
      }
    } catch {
      addBroken(url, sitemapFile, 'invalid sitemap URL');
    }
  }
}

// RSS item links must point at a built page.
const rssFile = path.join(dist, 'rss.xml');
if (!fs.existsSync(rssFile)) {
  addBroken('/rss.xml', rssFile, 'rss feed missing');
} else {
  const rss = fs.readFileSync(rssFile, 'utf8');
  for (const match of rss.matchAll(/<link>([^<]+)<\/link>/g)) {
    const url = match[1].trim();
    try {
      const parsed = new URL(url);
      if (parsed.hostname.replace(/^www\./, '') !== 'matthurley.dev') continue;
      if (parsed.pathname === '/writing/' || parsed.pathname === '/writing') continue; // channel link
      internalChecked += 1;
      if (!targetExists(path.join(dist, decodeURIComponent(parsed.pathname)))) {
        addBroken(parsed.pathname, rssFile, 'RSS link has no built page');
      }
    } catch {
      addBroken(url, rssFile, 'invalid RSS link');
    }
  }
}

// Service worker precache entries should exist too.
const swFile = path.join(dist, 'sw.js');
if (fs.existsSync(swFile)) {
  const sw = fs.readFileSync(swFile, 'utf8');
  for (const match of sw.matchAll(/['"](\/[a-z0-9][^'"]*)['"]/gi)) {
    const raw = match[1];
    if (raw.startsWith('/api/') || raw.includes('${')) continue;
    internalChecked += 1;
    if (!targetExists(path.join(dist, decodeURIComponent(raw)))) {
      addBroken(raw, swFile, 'service worker precache target missing');
    }
  }
} else {
  addBroken('/sw.js', swFile, 'service worker missing');
}

console.log(`[links] checked ${internalChecked} internal references across ${htmlFiles.length} HTML files`);

for (const [key, pages] of brokenInternal) {
  console.error(`  BROKEN ${key}  (in ${Array.from(pages).slice(0, 3).join(', ')})`);
}

// ---------- Outbound links ----------
const warnings = [];
const failures = [];

async function probe(url) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (compatible; matthurley.dev-link-check/1.0; +https://matthurley.dev)',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
  };
  const attempt = async (method) => {
    const res = await fetch(url, {
      method,
      redirect: 'follow',
      headers,
      signal: AbortSignal.timeout(12000)
    });
    if (method === 'GET') {
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
    }
    return res.status;
  };

  try {
    let status = await attempt('HEAD');
    if ([403, 405, 429, 500, 501, 503].includes(status)) {
      status = await attempt('GET');
    }
    return { status };
  } catch (error) {
    try {
      const status = await attempt('GET');
      return { status };
    } catch (secondError) {
      return { error: secondError instanceof Error ? secondError.message : 'fetch failed' };
    }
  }
}

const EXTERNAL_COUNT = externalLinks.size;

if (!internalOnly && EXTERNAL_COUNT > 0) {
  const entries = Array.from(externalLinks.keys());
  const results = new Map();
  const concurrency = 6;
  let cursor = 0;

  async function worker() {
    while (cursor < entries.length) {
      const url = entries[cursor++];
      const result = await probe(url);
      results.set(url, result);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, worker));

  for (const url of entries) {
    const result = results.get(url);
    if (result.error) {
      failures.push(`${url} — ${result.error}`);
    } else if ([401, 403, 405, 429, 999].includes(result.status)) {
      warnings.push(`${url} — HTTP ${result.status} (bot protection; verify by hand)`);
    } else if (result.status === 404 || result.status === 410) {
      failures.push(`${url} — HTTP ${result.status}`);
    } else if (result.status >= 500) {
      failures.push(`${url} — HTTP ${result.status}`);
    } else if (verbose) {
      console.log(`  ok ${result.status} ${url}`);
    }
  }
  console.log(`[links] checked ${EXTERNAL_COUNT} outbound URLs: ${EXTERNAL_COUNT - failures.length - warnings.length} ok, ${warnings.length} warnings, ${failures.length} failures`);
}

if (warnings.length) {
  console.warn('[links] warnings:');
  for (const warning of warnings) console.warn(`  WARN ${warning}`);
}
if (failures.length) {
  console.error('[links] failures:');
  for (const failure of failures) console.error(`  FAIL ${failure}`);
}

if (brokenInternal.size || failures.length) {
  console.error(`[links] FAILED — ${brokenInternal.size} broken internal reference(s), ${failures.length} dead outbound link(s).`);
  process.exit(1);
}
console.log('[links] OK');
