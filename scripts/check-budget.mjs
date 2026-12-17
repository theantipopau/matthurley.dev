// Simple speed budget checked on the built output. It catches accidental
// bloat before deploy: large HTML, CSS, JS, fonts, home-page images, or a
// third-party font request creeping back into the head.
//
// Run: npm run check:budget

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

if (!fs.existsSync(dist)) {
  console.error('[budget] dist/ not found — run npm run build first.');
  process.exit(1);
}

const gz = (buffer) => zlib.gzipSync(buffer, { level: 9 }).length;
const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
const rows = [];
let failed = false;

function check(name, bytes, limit, gzipBytes) {
  const ok = bytes <= limit;
  if (!ok) failed = true;
  const gzipText = gzipBytes === undefined ? '' : `, gzip ${kb(gzipBytes)}`;
  rows.push(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${kb(bytes)}${gzipText} (budget ${kb(limit)})`);
}

// 1. Home HTML
const homeFile = path.join(dist, 'index.html');
const homeHtml = fs.readFileSync(homeFile);
check('Home HTML', homeHtml.length, 60 * 1024, gz(homeHtml));

// 2. CSS bundle(s)
const astroDir = path.join(dist, '_astro');
const cssFiles = fs.existsSync(astroDir) ? fs.readdirSync(astroDir).filter((f) => f.endsWith('.css')) : [];
const cssRaw = cssFiles.reduce((sum, file) => {
  const buffer = fs.readFileSync(path.join(astroDir, file));
  check(`CSS ${file}`, buffer.length, 90 * 1024, gz(buffer));
  return sum + buffer.length;
}, 0);
check('CSS total', cssRaw, 90 * 1024);

// 3. Core JS (head + site scripts)
const coreJs = ['js/early.js', 'js/site.js', 'js/forms.js'];
let jsTotal = 0;
for (const rel of coreJs) {
  const file = path.join(dist, rel);
  if (!fs.existsSync(file)) {
    failed = true;
    rows.push(`FAIL ${rel}: missing`);
    continue;
  }
  const buffer = fs.readFileSync(file);
  jsTotal += buffer.length;
  const limit = rel.endsWith('early.js') ? 2 * 1024 : rel.endsWith('site.js') ? 26 * 1024 : 9 * 1024;
  check(rel, buffer.length, limit, gz(buffer));
}
check('Core JS total', jsTotal, 36 * 1024);

// 4. Self-hosted fonts
const fontsDir = path.join(dist, 'fonts');
const fontFiles = fs.existsSync(fontsDir) ? fs.readdirSync(fontsDir).filter((f) => f.endsWith('.woff2')) : [];
const fontsTotal = fontFiles.reduce((sum, file) => sum + fs.statSync(path.join(fontsDir, file)).size, 0);
check('Fonts total', fontsTotal, 220 * 1024);

// 5. Images referenced by the home page (all local <img src>)
const homeText = homeHtml.toString('utf8');
const imageRefs = Array.from(new Set(Array.from(homeText.matchAll(/<img[^>]+src="(\/[^"]+)"/g)).map((m) => m[1])));
let imageTotal = 0;
for (const ref of imageRefs) {
  const file = path.join(dist, decodeURIComponent(ref.split('?')[0]));
  if (!fs.existsSync(file)) {
    failed = true;
    rows.push(`FAIL home image missing: ${ref}`);
    continue;
  }
  const size = fs.statSync(file).size;
  imageTotal += size;
  check(`home image ${ref}`, size, 80 * 1024);
}
check('Home images total', imageTotal, 180 * 1024);

// 6. No third-party font requests in any built HTML file
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.html')) out.push(full);
  }
  return out;
}
const thirdPartyFonts = [];
for (const file of walk(dist)) {
  const html = fs.readFileSync(file, 'utf8');
  if (/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(html)) thirdPartyFonts.push(path.relative(dist, file));
}
if (thirdPartyFonts.length) {
  failed = true;
  rows.push(`FAIL third-party font request found in: ${thirdPartyFonts.slice(0, 5).join(', ')}`);
} else {
  rows.push('ok   No third-party font requests in built HTML');
}

console.log('[budget] speed budget');
for (const row of rows) console.log(`  ${row}`);

if (failed) {
  console.error('[budget] FAILED — at least one budget is over.');
  process.exit(1);
}
console.log('[budget] OK');
