import rawPosts from './writing-posts.json';

export interface WritingTag {
  label: string;
  type: string;
}

export interface WritingPost {
  slug: string;
  title: string;
  date: string;
  isoDate: string;
  readTime: string;
  tags: WritingTag[];
  keywords: string;
  excerpt: string;
  leadHtml: string;
  bodyHtml: string;
}

export interface TagSummary extends WritingTag {
  slug: string;
  count: number;
}

export interface TocItem {
  id: string;
  text: string;
}

export const posts = rawPosts as WritingPost[];

export const tagSlug = (label: string): string =>
  label
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const slugifyText = (text: string): string =>
  text
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

const decodeEntities = (text: string): string =>
  text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');

/** All tags used by writing, most-used first. */
export function getTags(allPosts: WritingPost[] = posts): TagSummary[] {
  const map = new Map<string, TagSummary>();
  for (const post of allPosts) {
    for (const tag of post.tags) {
      const slug = tagSlug(tag.label);
      const existing = map.get(slug);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(slug, { ...tag, slug, count: 1 });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export function postsWithTag(slug: string, allPosts: WritingPost[] = posts): WritingPost[] {
  return allPosts.filter((post) => post.tags.some((tag) => tagSlug(tag.label) === slug));
}

/**
 * Adds stable ids to h2/h3 headings and returns a table of contents built
 * from those headings. The source posts use plain <h3> headings without ids.
 */
export function addHeadingIds(html: string): { html: string; toc: TocItem[] } {
  const toc: TocItem[] = [];
  const used = new Map<string, number>();

  const withIds = html.replace(/<h([23])(\s[^>]*)?>([\s\S]*?)<\/h\1>/gi, (match, level, attrs = '', inner) => {
    const text = decodeEntities(inner.replace(/<[^>]+>/g, '')).trim();
    if (!text) return match;
    const base = slugifyText(text) || 'section';
    const seen = used.get(base) ?? 0;
    used.set(base, seen + 1);
    const id = seen === 0 ? `section-${base}` : `section-${base}-${seen + 1}`;
    toc.push({ id, text });
    if (/\bid\s*=/.test(attrs)) return match;
    return `<h${level}${attrs} id="${id}">${inner}</h${level}>`;
  });

  return { html: withIds, toc };
}

/**
 * Related posts by shared tags, then newest first. Falls back to the newest
 * other posts so every article always links onward somewhere useful.
 */
export function getRelatedPosts(post: WritingPost, allPosts: WritingPost[] = posts, limit = 3): WritingPost[] {
  const ownTags = new Set(post.tags.map((tag) => tag.label));
  const score = (other: WritingPost) => other.tags.filter((tag) => ownTags.has(tag.label)).length;
  return allPosts
    .filter((other) => other.slug !== post.slug)
    .map((other, index) => ({ other, index, shared: score(other) }))
    .sort((a, b) => b.shared - a.shared || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.other);
}
