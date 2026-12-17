// Builds the one-page A4 capability statement PDF from src/data/capability.json.
// Output: public/downloads/matthurley-capabilities.pdf
//
// Run: npm run pdf   (also runs automatically before astro build)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fontsDir = path.join(root, 'scripts', 'fonts');
const data = JSON.parse(fs.readFileSync(path.join(root, 'src', 'data', 'capability.json'), 'utf8'));
const outDir = path.join(root, 'public', 'downloads');
const outFile = path.join(outDir, 'matthurley-capabilities.pdf');
fs.mkdirSync(outDir, { recursive: true });

const C = {
  bg: '#f7f2e7',
  surface: '#ffffff',
  ink: '#201c17',
  muted: '#5c5346',
  faint: '#7a6f60',
  brand: '#b85a29',
  brandStrong: '#96491f',
  line: '#ddd2c0',
  dark: '#17140f'
};

const M = 36;
const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Title: `${data.title} — ${data.name}`, Author: data.name, Subject: data.tagline } });
const stream = fs.createWriteStream(outFile);
doc.pipe(stream);

doc.registerFont('Body', path.join(fontsDir, 'InstrumentSans-Regular.ttf'));
doc.registerFont('BodySemi', path.join(fontsDir, 'InstrumentSans-SemiBold.ttf'));
doc.registerFont('BodyBold', path.join(fontsDir, 'InstrumentSans-Bold.ttf'));
doc.registerFont('Display', path.join(fontsDir, 'BricolageGrotesque-Bold.ttf'));
doc.registerFont('DisplayMedium', path.join(fontsDir, 'BricolageGrotesque-Medium.ttf'));
doc.registerFont('Mono', path.join(fontsDir, 'JetBrainsMono-Medium.ttf'));

const pageW = doc.page.width;
const pageH = doc.page.height;
const contentW = pageW - M * 2;

// Page background
doc.rect(0, 0, pageW, pageH).fill(C.bg);

// ---------- Header band ----------
const headerH = 132;
doc.rect(0, 0, pageW, headerH).fill(C.dark);
doc.rect(0, 0, 8, headerH).fill(C.brand);

doc.font('Mono').fontSize(8).fillColor('#ef9862').text('MATTHURLEY.DEV', M, 24, { characterSpacing: 1.6 });
doc.font('Mono').fontSize(7.5).fillColor('#b3aa9c').text('CAPABILITY STATEMENT', M, 24, { width: contentW, align: 'right', characterSpacing: 1.2 });

doc.font('Display').fontSize(21).fillColor('#f5f1e8').text(data.tagline, M, 44, { width: contentW, lineGap: -1, height: 48 });
doc.font('BodySemi').fontSize(8.6).fillColor('#ef9862').text(`${data.name}  ·  ${data.location}  ·  ${data.email}`, M, 108, { width: contentW });

// ---------- Intro ----------
let y = headerH + 16;
doc.font('Body').fontSize(8.8).fillColor(C.ink).text(data.summary, M, y, { width: contentW, lineGap: 1.6 });
y = doc.y + 12;

const sectionTitle = (label) => {
  doc.font('Mono').fontSize(7.5).fillColor(C.brandStrong).text(label.toUpperCase(), M, y, { characterSpacing: 1.3 });
  doc.moveTo(M, y + 12).lineTo(M + contentW, y + 12).lineWidth(0.8).strokeColor(C.line).stroke();
  y += 20;
};

// ---------- What I do ----------
sectionTitle('What I do');
const colW = (contentW - 14) / 2;
const serviceRowH = 44;
data.services.forEach((service, index) => {
  const col = index % 2;
  const row = Math.floor(index / 2);
  const x = M + col * (colW + 14);
  const top = y + row * serviceRowH;
  doc.rect(x, top, colW, 36).fill(C.surface);
  doc.rect(x, top, 2.2, 36).fill(C.brand);
  doc.font('BodyBold').fontSize(8.6).fillColor(C.ink).text(service.title, x + 9, top + 5, { width: colW - 16 });
  doc.font('Body').fontSize(7.3).fillColor(C.muted).text(service.text, x + 9, top + 16, { width: colW - 16, height: 20, lineGap: 0.8 });
});
y += serviceRowH * 2 + 4;

// ---------- Selected work ----------
sectionTitle('Selected work');
for (const item of data.work) {
  const startY = y;
  doc.font('BodyBold').fontSize(9.2).fillColor(C.ink).text(item.name, M, startY, { width: 150 });
  doc.font('Body').fontSize(7.2).fillColor(C.brandStrong).text(item.kind, M, startY + 11.5, { width: 150 });
  doc.font('Body').fontSize(8.1).fillColor(C.muted).text(item.text, M + 160, startY, { width: contentW - 160, lineGap: 1.4 });
  y = Math.max(doc.y, startY + 20) + 7;
}
y += 2;

// ---------- How I work ----------
sectionTitle('How I work');
const stepW = (contentW - 20) / 3;
data.process.forEach((step, index) => {
  const x = M + index * (stepW + 10);
  doc.font('Mono').fontSize(7).fillColor(C.brandStrong).text(`0${index + 1}`, x, y);
  doc.font('BodyBold').fontSize(8.3).fillColor(C.ink).text(step.title, x, y + 11, { width: stepW });
  doc.font('Body').fontSize(7.3).fillColor(C.muted).text(step.text, x, y + 23, { width: stepW, lineGap: 0.8 });
});
y += 58;

// ---------- At a glance ----------
const proofY = y;
doc.rect(M, proofY, contentW, 44).fill(C.dark);
const metricW = contentW / data.proof.length;
data.proof.forEach((metric, index) => {
  const x = M + index * metricW + 10;
  doc.font('Display').fontSize(15).fillColor('#ef9862').text(metric.value, x, proofY + 8, { width: metricW - 16 });
  doc.font('Body').fontSize(6.8).fillColor('#d8cfbf').text(metric.label, x, proofY + 26, { width: metricW - 16, height: 16, lineGap: 0.4 });
});
y = proofY + 54;

// ---------- Footer / CTA ----------
const footerY = pageH - 86;
doc.moveTo(M, footerY - 10).lineTo(M + contentW, footerY - 10).lineWidth(0.8).strokeColor(C.line).stroke();
doc.font('DisplayMedium').fontSize(11).fillColor(C.ink).text(data.cta, M, footerY, { width: contentW - 120, lineGap: 0.5 });
doc.font('BodyBold').fontSize(8.6).fillColor(C.brandStrong).text(data.email, M + contentW - 120, footerY, { width: 120, align: 'right' });
doc.font('Body').fontSize(7).fillColor(C.faint).text(`${data.site}  ·  ${data.github}  ·  ${data.linkedin}`, M, footerY + 27, { width: contentW, lineBreak: false });

const pageCount = doc.bufferedPageRange().count;
doc.end();

await new Promise((resolve, reject) => {
  stream.on('finish', resolve);
  stream.on('error', reject);
});

if (pageCount !== 1) {
  console.error(`[pdf] capability statement overflowed to ${pageCount} pages — shorten content in src/data/capability.json`);
  process.exit(1);
}
console.log(`[pdf] wrote ${path.relative(root, outFile)} (${Math.round(fs.statSync(outFile).size / 1024)} KB, 1 page)`);
