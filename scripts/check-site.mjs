// Live-site health check: uptime of key routes and files, TLS certificate
// expiry, and the domain email DNS records (MX, SPF, DMARC).
//
// Run: npm run check:site        (defaults to https://matthurley.dev)
//      CHECK_URL=http://127.0.0.1:8788 node scripts/check-site.mjs
// No dependencies — uses built-in fetch, dns and tls.

import dns from 'node:dns/promises';
import tls from 'node:tls';

const base = (process.env.CHECK_URL || 'https://matthurley.dev').replace(/\/+$/, '');
const isProductionHost = base === 'https://matthurley.dev';
const failures = [];
const warnings = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function checkUrl(pathname, { retries = 2, validate } = {}) {
  let lastError = '';
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(`${base}${pathname}`, {
        redirect: 'follow',
        headers: { 'User-Agent': 'matthurley.dev-uptime-check/1.0' },
        signal: AbortSignal.timeout(15000)
      });
      const type = res.headers.get('content-type') || '';
      if (res.status !== 200) {
        lastError = `HTTP ${res.status} (${type || 'no content-type'})`;
      } else if (validate) {
        const body = await res.text();
        const problem = validate(body, type);
        if (!problem) return; // validators print their own detail line
        lastError = problem;
      } else {
        try {
          await res.body?.cancel();
        } catch {
          /* ignore */
        }
        console.log(`  ok   ${pathname}  ${res.status} ${type.split(';')[0]}`);
        return;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'fetch failed';
    }
    if (attempt < retries) await sleep(2500);
  }
  failures.push(`${base}${pathname} — ${lastError}`);
  console.error(`  FAIL ${pathname} — ${lastError}`);
}

console.log(`[site] checking ${base}`);

await Promise.all([
  checkUrl('/'),
  checkUrl('/projects/'),
  checkUrl('/writing/'),
  checkUrl('/about/'),
  checkUrl('/contact/'),
  checkUrl('/now/'),
  checkUrl('/capabilities/'),
  checkUrl('/offline/'),
  checkUrl('/rss.xml', {
    validate: (body, type) => {
      if (!/xml/i.test(type)) return `unexpected content-type ${type}`;
      if (body.includes('<rss') && body.includes('<item>')) {
        console.log(`  ok   /rss.xml  ${type.split(';')[0]}  ${(body.match(/<item>/g) || []).length} items`);
        return null;
      }
      return 'RSS feed has no items';
    }
  }),
  checkUrl('/sitemap.xml', {
    validate: (body, type) => {
      if (!/xml/i.test(type)) return `unexpected content-type ${type}`;
      if (body.includes('<urlset') && body.includes('<loc>')) {
        console.log(`  ok   /sitemap.xml  ${type.split(';')[0]}  ${(body.match(/<loc>/g) || []).length} URLs`);
        return null;
      }
      return 'sitemap has no URLs';
    }
  }),
  checkUrl('/robots.txt'),
  checkUrl('/sw.js', {
    validate: (body, type) => {
      if (/javascript/i.test(type) && body.includes('matthurley-') && body.includes('offline')) {
        console.log(`  ok   /sw.js  ${type.split(';')[0]}`);
        return null;
      }
      return 'service worker did not look right';
    }
  }),
  checkUrl('/downloads/matthurley-capabilities.pdf', {
    validate: (body, type) => {
      if (/pdf/i.test(type) && body.startsWith('%PDF')) {
        console.log(`  ok   /downloads/matthurley-capabilities.pdf  ${type.split(';')[0]}`);
        return null;
      }
      return 'capability PDF missing or not a PDF';
    }
  }),
  checkUrl('/og/writing/southern-spear-ai-ue5-skills.png', {
    validate: (body, type) => {
      if (/image\/png/i.test(type) && body.length > 1000) {
        console.log(`  ok   /og/writing/southern-spear-ai-ue5-skills.png  ${type.split(';')[0]}`);
        return null;
      }
      return 'share image missing or not a PNG';
    }
  })
]);

// ---------- Live product links (warnings only) ----------
const products = [
  'https://omencore.info',
  'https://demo.sophiastars.info',
  'https://hurleycomputers.au',
  'https://theantipopau.github.io/southernspear-site/'
];
const productResults = await Promise.all(
  products.map(async (url) => {
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'matthurley.dev-uptime-check/1.0' } });
      await res.body?.cancel();
      return { url, status: res.status };
    } catch (error) {
      return { url, error: error instanceof Error ? error.message : 'fetch failed' };
    }
  })
);
for (const item of productResults) {
  if (item.error || item.status >= 400) {
    const line = `${item.url} — ${item.error || `HTTP ${item.status}`}`;
    warnings.push(line);
    console.warn(`  WARN ${line}`);
  } else {
    console.log(`  ok   ${item.url}  ${item.status}`);
  }
}

// ---------- TLS certificate ----------
if (isProductionHost) {
  await new Promise((resolve) => {
    const socket = tls.connect({ host: 'matthurley.dev', port: 443, servername: 'matthurley.dev', timeout: 12000 }, () => {
      try {
        const cert = socket.getPeerCertificate();
        const validTo = new Date(cert.valid_to);
        const daysLeft = Math.floor((validTo.getTime() - Date.now()) / 86400000);
        const issuer = cert.issuer?.O || cert.issuer?.CN || 'unknown issuer';
        if (!socket.authorized) {
          failures.push(`TLS certificate not trusted — ${socket.authorizationError}`);
          console.error(`  FAIL TLS certificate not trusted — ${socket.authorizationError}`);
        } else if (daysLeft < 14) {
          failures.push(`TLS certificate expires in ${daysLeft} days (${cert.valid_to})`);
          console.error(`  FAIL TLS certificate expires in ${daysLeft} days (${cert.valid_to})`);
        } else {
          if (daysLeft < 30) warnings.push(`TLS certificate expires in ${daysLeft} days (${cert.valid_to})`);
          console.log(`  ok   TLS certificate trusted (${issuer}), ${daysLeft} days left (until ${cert.valid_to})`);
        }
      } catch (error) {
        failures.push(`TLS check failed — ${error instanceof Error ? error.message : 'unknown error'}`);
        console.error('  FAIL TLS check failed');
      }
      socket.end();
      resolve();
    });
    socket.on('timeout', () => {
      failures.push('TLS check timed out');
      console.error('  FAIL TLS check timed out');
      socket.destroy();
      resolve();
    });
    socket.on('error', (error) => {
      failures.push(`TLS check error — ${error.message}`);
      console.error(`  FAIL TLS check error — ${error.message}`);
      resolve();
    });
  });

  // ---------- Domain email DNS ----------
  try {
    const mx = await dns.resolveMx('matthurley.dev');
    const hosts = mx.map((record) => record.exchange);
    if (!hosts.length) {
      failures.push('No MX records for matthurley.dev — inbound email will fail');
      console.error('  FAIL no MX records');
    } else {
      console.log(`  ok   MX records: ${hosts.join(', ')}`);
    }
  } catch (error) {
    failures.push(`MX lookup failed for matthurley.dev — ${error.code || error.message}`);
    console.error(`  FAIL MX lookup — ${error.code || error.message}`);
  }

  try {
    const txt = (await dns.resolveTxt('matthurley.dev')).map((parts) => parts.join(''));
    const spf = txt.find((record) => record.toLowerCase().startsWith('v=spf1'));
    if (!spf) {
      failures.push('No SPF record for matthurley.dev');
      console.error('  FAIL no SPF record');
    } else if (!spf.includes('_spf.mx.cloudflare.net')) {
      warnings.push(`SPF record does not include Cloudflare Email Routing: ${spf}`);
      console.log(`  ok   SPF record present: ${spf}`);
    } else {
      console.log(`  ok   SPF record: ${spf}`);
    }
  } catch (error) {
    failures.push(`SPF lookup failed for matthurley.dev — ${error.code || error.message}`);
    console.error(`  FAIL SPF lookup — ${error.code || error.message}`);
  }

  try {
    const dmarc = (await dns.resolveTxt('_dmarc.matthurley.dev')).map((parts) => parts.join('')).find((record) => record.toLowerCase().startsWith('v=dmarc1'));
    if (!dmarc) {
      failures.push('No DMARC record for matthurley.dev');
      console.error('  FAIL no DMARC record');
    } else {
      console.log(`  ok   DMARC record: ${dmarc}`);
    }
  } catch (error) {
    failures.push(`DMARC lookup failed for _dmarc.matthurley.dev — ${error.code || error.message}`);
    console.error(`  FAIL DMARC lookup — ${error.code || error.message}`);
  }
}

// ---------- Summary ----------
console.log(`[site] ${warnings.length} warning(s), ${failures.length} failure(s)`);
if (failures.length) {
  console.error('[site] FAILED');
  for (const failure of failures) console.error(`  FAIL ${failure}`);
  process.exit(1);
}
console.log('[site] OK');
