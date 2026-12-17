// Generates branded 1200x630 share images for every writing post and
// flagship project. Output goes to public/og/ and is served as a static file.
//
// Run: npm run og   (also runs automatically before astro build)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import * as fontkit from 'fontkit';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fontsDir = path.join(root, 'scripts', 'fonts');

const FONT_FILES = [
  'BricolageGrotesque-Bold.ttf',
  'BricolageGrotesque-Medium.ttf',
  'InstrumentSans-Regular.ttf',
  'InstrumentSans-SemiBold.ttf',
  'InstrumentSans-Bold.ttf',
  'JetBrainsMono-Medium.ttf'
].map((file) => path.join(fontsDir, file));

const displayFont = fontkit.openSync(path.join(fontsDir, 'BricolageGrotesque-Bold.ttf'));
const monoFont = fontkit.openSync(path.join(fontsDir, 'JetBrainsMono-Medium.ttf'));

const escapeXml = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const textWidth = (text, fontSize) => (displayFont.layout(text).advanceWidth / displayFont.unitsPerEm) * fontSize;
const monoWidth = (text, fontSize, tracking = 1.2) =>
  (monoFont.layout(text).advanceWidth / monoFont.unitsPerEm) * fontSize + Math.max(0, text.length - 1) * tracking;

/** Footer meta must never collide with the brand name (max ~700px at the right). */
function fitMeta(meta) {
  const clean = String(meta).replace(/\s+/g, ' ').trim();
  for (const size of [17, 16, 15, 14, 13]) {
    if (monoWidth(clean, size) <= 700) return { size, text: clean };
  }
  let text = clean;
  while (text.length > 8 && monoWidth(`${text}…`, 13) > 700) text = text.slice(0, -1).trimEnd();
  return { size: 13, text: `${text}…` };
}

/** Greedy word wrap that measures the real font, not a character estimate. */
function wrapTitle(title, fontSize, maxWidth) {
  const words = title.split(/\s+/).filter(Boolean);
  const lines = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (current && textWidth(next, fontSize) > maxWidth) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function fitTitle(title) {
  for (const size of [72, 66, 60, 54, 48, 42]) {
    const lines = wrapTitle(title, size, 1030);
    if (lines.length <= 4 && lines.every((line) => textWidth(line, size) <= 1040)) {
      return { size, lines };
    }
  }
  const lines = wrapTitle(title, 42, 1030).slice(0, 5);
  return { size: 42, lines };
}

function buildSvg({ eyebrow, title, meta }) {
  const { size, lines } = fitTitle(title);
  const footerMeta = fitMeta(meta);
  const lineHeight = Math.round(size * 1.08);
  const blockHeight = lines.length * lineHeight;
  // Sit the title block optically centred between the eyebrow and footer rule.
  const top = 196 + Math.max(0, (250 - blockHeight) / 2);

  const titleSvg = lines
    .map(
      (line, index) =>
        `<text x="86" y="${Math.round(top + size * 0.82 + index * lineHeight)}" font-family="Bricolage Grotesque" font-weight="800" font-size="${size}" fill="#f5f1e8" letter-spacing="-1.5">${escapeXml(line)}</text>`
    )
    .join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <radialGradient id="glow" cx="88%" cy="0%" r="78%">
      <stop offset="0%" stop-color="#d97b45" stop-opacity="0.34"/>
      <stop offset="48%" stop-color="#a8512a" stop-opacity="0.1"/>
      <stop offset="100%" stop-color="#0a0908" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="cool" cx="0%" cy="100%" r="60%">
      <stop offset="0%" stop-color="#8a9bab" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#0a0908" stop-opacity="0"/>
    </radialGradient>
    <pattern id="grid" width="52" height="52" patternUnits="userSpaceOnUse">
      <path d="M 52 0 L 0 0 0 52" fill="none" stroke="#f5f1e8" stroke-opacity="0.035" stroke-width="1"/>
    </pattern>
  </defs>
  <rect width="1200" height="630" fill="#0a0908"/>
  <rect width="1200" height="630" fill="url(#grid)"/>
  <rect width="1200" height="630" fill="url(#glow)"/>
  <rect width="1200" height="630" fill="url(#cool)"/>

  <rect x="0" y="0" width="12" height="630" fill="#d97b45"/>
  <rect x="86" y="72" width="44" height="5" rx="2.5" fill="#ef9862"/>

  <text x="86" y="128" font-family="JetBrains Mono" font-weight="500" font-size="21" letter-spacing="3.2" fill="#ef9862">MATTHURLEY.DEV</text>
  <text x="1114" y="128" text-anchor="end" font-family="JetBrains Mono" font-weight="500" font-size="19" letter-spacing="2.4" fill="#b3aa9c">${escapeXml(eyebrow)}</text>

  ${titleSvg}

  <line x1="86" y1="522" x2="1114" y2="522" stroke="#f5f1e8" stroke-opacity="0.16" stroke-width="1.5"/>
  <text x="86" y="570" font-family="Instrument Sans" font-weight="700" font-size="26" fill="#f5f1e8">matthurley.dev</text>
  <text x="1114" y="569" text-anchor="end" font-family="JetBrains Mono" font-weight="500" font-size="${footerMeta.size}" letter-spacing="1.2" fill="#b3aa9c">${escapeXml(footerMeta.text)}</text>
</svg>`;
}

function render(spec, outputPath) {
  const svg = buildSvg(spec);
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1200 },
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'Instrument Sans' }
  });
  const png = resvg.render().asPng();
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, png);
  return png.length;
}

const posts = JSON.parse(fs.readFileSync(path.join(root, 'src', 'data', 'writing-posts.json'), 'utf8'));
const projects = JSON.parse(fs.readFileSync(path.join(root, 'src', 'data', 'share-images.json'), 'utf8'));

let count = 0;

for (const post of posts) {
  const spec = {
    eyebrow: `WRITING · ${post.readTime.replace(/\s*read$/i, '').toUpperCase()}`,
    title: post.title,
    meta: `${post.date} · ${post.tags.map((tag) => tag.label).join(' / ')}`
  };
  const file = path.join(root, 'public', 'og', 'writing', `${post.slug}.png`);
  render(spec, file);
  count += 1;
}

for (const project of projects) {
  const spec = {
    eyebrow: project.eyebrow,
    title: project.title,
    meta: project.meta
  };
  const file = path.join(root, 'public', 'og', 'projects', `${project.id}.png`);
  render(spec, file);
  count += 1;
}

// A couple of standalone pages get their own card too.
render(
  {
    eyebrow: 'CAPABILITY STATEMENT',
    title: 'Software that holds up under real conditions.',
    meta: 'Services · Selected work · How I work · One page'
  },
  path.join(root, 'public', 'og', 'capabilities.png')
);
render(
  {
    eyebrow: 'NOW · BUILD LOG',
    title: 'What I am building and shipping now.',
    meta: 'Latest releases · Current phases · Recent writing'
  },
  path.join(root, 'public', 'og', 'now.png')
);
count += 2;

console.log(`[og] generated ${count} share images in public/og/`);
