import { existsSync } from 'node:fs';
import { getCollection } from 'astro:content';
import { getPublishedPosts, getSitemapEntries } from '../scripts/publication';
import { absoluteUrl, escapeXml, withTrailingSlash } from '../scripts/seo';

// The wiki lives only on the local machine and is git-ignored, so a clean
// checkout has no wiki content and publishes no wiki URLs.
const wikiContentAvailable = existsSync('src/content/wiki');
const wikiPath = (entry) => withTrailingSlash(`/wiki/${typeof entry === 'string' ? entry : entry.id}`);

const urlEntry = ({ loc, lastmod, changefreq, priority }) => [
  '  <url>',
  `    <loc>${escapeXml(loc)}</loc>`,
  lastmod ? `    <lastmod>${new Date(lastmod).toISOString()}</lastmod>` : '',
  changefreq ? `    <changefreq>${changefreq}</changefreq>` : '',
  priority ? `    <priority>${priority}</priority>` : '',
  '  </url>',
].filter(Boolean).join('\n');

export async function GET(context) {
  const site = context.site;
  const wikiEntries = wikiContentAvailable ? await getCollection('wiki') : [];
  const urls = [
    ...getSitemapEntries(await getPublishedPosts(), site),
    ...wikiEntries.map((entry) => ({
      loc: absoluteUrl(wikiPath(entry), site),
      lastmod: entry.data.updatedDate,
      changefreq: 'monthly',
      priority: '0.6',
    })),
  ];

  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map(urlEntry),
    '</urlset>',
  ].join('\n');

  return new Response(body, {
    headers: {
      'Content-Type': 'application/xml',
    },
  });
}
