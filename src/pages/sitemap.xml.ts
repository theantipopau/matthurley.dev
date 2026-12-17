import type { APIRoute } from 'astro';
import { posts, getTags, postsWithTag } from '../data/writing';

const SITE = 'https://matthurley.dev';

export const GET: APIRoute = () => {
  const today = new Date().toISOString().slice(0, 10);
  const pages = [
    { path: '/', priority: '1.0', changefreq: 'weekly' },
    { path: '/projects', priority: '0.9', changefreq: 'weekly' },
    { path: '/writing', priority: '0.8', changefreq: 'weekly' },
    { path: '/now/', priority: '0.7', changefreq: 'weekly' },
    { path: '/capabilities/', priority: '0.7', changefreq: 'monthly' },
    { path: '/about', priority: '0.7', changefreq: 'monthly' },
    { path: '/contact', priority: '0.6', changefreq: 'monthly' },
    { path: '/projects/rigmateau', priority: '0.5', changefreq: 'monthly' }
  ];

  const tagUrls = getTags(posts).map((tag) => {
    const tagged = postsWithTag(tag.slug, posts);
    return {
      loc: `${SITE}/writing/tag/${tag.slug}/`,
      lastmod: tagged[0]?.isoDate ?? today
    };
  });

  const urls = [
    ...pages.map(
      (page) => `  <url>
    <loc>${SITE}${page.path}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>${page.changefreq}</changefreq>
    <priority>${page.priority}</priority>
  </url>`
    ),
    ...posts.map(
      (post) => `  <url>
    <loc>${SITE}/writing/${post.slug}/</loc>
    <lastmod>${post.isoDate}</lastmod>
    <changefreq>yearly</changefreq>
    <priority>0.6</priority>
  </url>`
    ),
    ...tagUrls.map(
      (tag) => `  <url>
    <loc>${tag.loc}</loc>
    <lastmod>${tag.lastmod}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.4</priority>
  </url>`
    )
  ].join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;

  return new Response(xml, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' }
  });
};
