# Matt Hurley — matthurley.dev

Professional portfolio for Matt Hurley: practical, privacy-first software for education, hardware, and operations teams.

**Live site:** [https://matthurley.dev](https://matthurley.dev)

## Tech stack

- **Framework:** Astro 4 (static output)
- **Hosting:** Cloudflare Pages (static assets + Pages Functions under `/api/*`)
- **Styling:** plain CSS with dark/light themes, self-hosted fonts, reduced-motion support
- **Forms:** Cloudflare Turnstile + Cloudflare Email Sending (contact), Buttondown (email subscriptions)
- **Analytics:** Plausible (page views + custom conversion events)
- **Build-time assets:** share images with `@resvg/resvg-js`, one-page PDF with `pdfkit`

## Local development

```bash
npm install
npm run dev          # http://127.0.0.1:4321
npm run build        # regenerates share images + PDF, then builds to dist/
npm run preview      # serve dist/ with astro preview
```

To test the Pages Functions and `_headers` locally, use Wrangler against the built output:

```bash
npm run build
npx --yes wrangler@4 pages dev dist --port 8788 --ip 127.0.0.1
```

With no secrets configured, `POST /api/contact` and `POST /api/subscribe` return `503` with a `not_configured` message, and the forms show the direct-email fallback.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run build` | Generates OG images and capability PDF, then runs `astro build` |
| `npm run og` | Regenerates all 1200×630 share images in `public/og/` |
| `npm run pdf` | Regenerates `public/downloads/matthurley-capabilities.pdf` (fails if it overflows one page) |
| `npm run check:budget` | Speed budget on built HTML, CSS, JS, fonts and home images |
| `npm run check:links` | Checks built internal links, assets, sitemap/RSS/service-worker targets and outbound links |
| `npm run check:site` | Live uptime, TLS expiry, and email DNS (MX / SPF / DMARC) check |
| `npm run deploy` | Builds, then deploys `dist/` to Cloudflare Pages with Wrangler 4 |

Useful flags: `node scripts/check-links.mjs --internal-only` (skip HTTP checks) or `--verbose`. Set `CHECK_URL=http://127.0.0.1:8788` to run `check:site` against a local Wrangler server.

## Project structure

```text
src/
  components/        Logo, ProofFigure, OutcomeStrip, FlowDiagram, SubscribeForm
  data/
    github.ts        GitHub repos + releases fetched at build time (with snapshots)
    writing.ts       Tag helpers, related posts, heading ids + table of contents
    writing-posts.json
    share-images.json
    capability.json  Shared by /capabilities page and the PDF generator
  layouts/Layout.astro   OG/Twitter/article meta, fonts, header, footer
  pages/
    index.astro, projects.astro, projects/rigmateau.astro
    writing.astro, writing/[slug].astro, writing/tag/[tag].astro
    contact.astro, about.astro
    capabilities.astro, now.astro, offline.astro
    rss.xml.ts, sitemap.xml.ts, sw.js.ts
  styles/global.css
public/
  fonts/             Self-hosted latin woff2 files
  proof/             WebP screenshots and key art used as visual proof
  og/                Generated share images (writing, projects, capabilities, now)
  downloads/         Generated one-page capability statement PDF
  js/                early.js, site.js, forms.js, projects.js, writing.js, contact.js
  _headers           CSP, security headers, cache rules
functions/
  api/contact.js     POST /api/contact — Turnstile + contact-mail Worker
  api/subscribe.js   POST /api/subscribe — Buttondown
  _lib/http.js       Shared validation, JSON, Turnstile helpers
workers/
  contact-mail/      Worker that sends contact form email via Cloudflare Email Sending
scripts/
  generate-og.mjs
  generate-capability-pdf.mjs
  check-links.mjs
  check-budget.mjs
  check-site.mjs
  fonts/             Static TTF instances used by the OG and PDF generators
.github/workflows/
  ci.yml             Build + budget + link check on pull requests
  deploy.yml         Deploy on push, weekly scheduled rebuild, post-deploy site check
  monitor.yml        Uptime, TLS and email DNS check every 6 hours
```

## Writing and tags

Posts live in `src/data/writing-posts.json`. Tags are derived automatically:

- `/writing/tag/<slug>/` pages are built from the tags in the posts.
- Each post gets heading ids and a table of contents when it has 3+ subheadings.
- Related posts are picked by shared tags, then newest first.
- Each post gets its own share image and `og:type=article` metadata.

## Environment variables and services

### Contact form (`/contact` → `/api/contact`)

| Name | Where | Required | Purpose |
| --- | --- | --- | --- |
| `PUBLIC_TURNSTILE_SITE_KEY` | Build-time env (local `.env` or GitHub Actions repository **variable**) | Yes, to show the widget | Public Turnstile site key |
| `TURNSTILE_SECRET_KEY` | Cloudflare Pages env | Yes | Verifies Turnstile tokens server-side |
| `MAIL_WORKER_URL` | Cloudflare Pages env | Yes | URL of the `matthurley-contact-mail` Worker |
| `MAIL_WORKER_SECRET` | Cloudflare Pages env | Yes | Shared secret that matches the Worker's `MAIL_SECRET` |

How it works:
1. `/api/contact` checks the honeypot field, validates lengths and email, and verifies Turnstile (`action=contact`).
2. The Pages Function sends the message to the `matthurley-contact-mail` Worker (`workers/contact-mail/`) with the shared secret.
3. The Worker sends a plain-text + HTML email with Cloudflare Email Sending to the verified Email Routing destination (`matt.hurley91@gmail.com`). It sends from `website@matthurley.dev` and sets `Reply-To` to the visitor's email.

The function never logs message bodies. If the keys are missing, the form stays visible and explains that the form is not open yet, with `matt@matthurley.dev` as the fallback.

Setup and Worker deploy:
1. Create a Turnstile widget for `matthurley.dev`, `www.matthurley.dev`, `matthurley-web.pages.dev` and `localhost`. Put the site key in `PUBLIC_TURNSTILE_SITE_KEY` and the secret in `TURNSTILE_SECRET_KEY`.
2. Deploy the mail Worker and set its secret:
   ```bash
   cd workers/contact-mail
   npx wrangler deploy
   npx wrangler secret put MAIL_SECRET
   ```
3. Put `https://matthurley-contact-mail.matt-hurley91.workers.dev/` in `MAIL_WORKER_URL` and the same secret value in `MAIL_WORKER_SECRET` (Cloudflare Pages env, Production and Preview).
4. Rebuild or redeploy.

### Email subscriptions (`/api/subscribe`)

| Name | Where | Required | Purpose |
| --- | --- | --- | --- |
| `BUTTONDOWN_API_KEY` | Cloudflare Pages env | Yes | Adds subscribers through the Buttondown API (`tags: ["website"]`) |
| `TURNSTILE_SECRET_KEY` | Cloudflare Pages env | Optional | When set, subscription requests also verify Turnstile (`action=subscribe`) |

Enable double opt-in and unsubscribe links in the Buttondown dashboard. Turnstile tokens are single-use, so the contact and subscribe widgets each have their own slot. If `BUTTONDOWN_API_KEY` is missing, the endpoint returns `503` and the form points readers to the RSS feed and direct email.

### Conversion tracking (Plausible)

Custom events are sent with `window.plausible(name, { props })` through `mhTrack()` in `public/js/site.js`. Add these as custom event goals in Plausible:

- `Contact CTA` (`place`: header / body / footer)
- `Contact form submit`, `Contact form success`, `Contact form error`
- `Subscribe submit`, `Subscribe success`, `Subscribe error`
- `Project link` (`project`, `host`)
- `RSS click`
- `Email click`
- `Email copy`
- `Capability PDF download`

## Automated deploys and monitoring

Repository secrets (Settings → Secrets and variables → Actions):

- `CLOUDFLARE_API_TOKEN` — API token with **Account → Cloudflare Pages: Edit** and **Account → Workers Scripts: Edit** permissions
- `CLOUDFLARE_ACCOUNT_ID` — Cloudflare account ID

Repository variable:

- `PUBLIC_TURNSTILE_SITE_KEY` — public Turnstile site key used at build time

Workflows:

- **CI** (`ci.yml`) — on pull requests: `npm ci`, build, speed budget, link check.
- **Deploy to Cloudflare Pages** (`deploy.yml`) — on push to `master`/`main`, on a weekly schedule (Mondays 06:17 AEST), and manually. Builds, checks budget and links, deploys the mail Worker and the Pages site with `cloudflare/wrangler-action`, waits 20 seconds, then runs `check:site`.
- **Site monitor** (`monitor.yml`) — every 6 hours and manually: checks key routes/files, TLS certificate expiry, live product links, and email DNS (MX, SPF, DMARC). A failing check fails the workflow run.

## Domain email and uptime

`matthurley.dev` uses Cloudflare Email Routing:

- MX: `route1/route2/route3.mx.cloudflare.net`
- SPF: `v=spf1 include:_spf.mx.cloudflare.net ~all`
- DMARC: `v=DMARC1; p=reject`

`scripts/check-site.mjs` verifies these records, the TLS certificate (fails under 14 days remaining), and core routes on every scheduled monitor run.

## Accessibility, motion and speed

- Fonts are self-hosted and preloaded; no Google Fonts request at runtime.
- `prefers-reduced-motion: reduce` disables animations, transitions, hover transforms, smooth scrolling and view transitions, and turns the marquee into a static wrapped list.
- Global `:focus-visible` outlines cover links, buttons, inputs, selects, textareas and the skip target.
- Muted/faint text tokens are tuned to meet WCAG AA contrast in both themes.
- Images have width/height attributes to avoid layout shift; project logos and proof screenshots are WebP.
- Speed budget (enforced by `npm run check:budget`): home HTML ≤ 60 KB, CSS ≤ 90 KB, core JS ≤ 36 KB, fonts ≤ 220 KB, home images ≤ 180 KB, no third-party font requests.
- The service worker (`/sw.js`) is rebuilt on every deploy with a new cache name. Navigations are network-first with an `/offline/` fallback; assets are served from cache and refreshed in the background; failed assets return 503 instead of the home page HTML.
