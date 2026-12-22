// /sitemap.xml, with one entry per genre landing page from genres.js.
import { GENRES } from './_lib/genres.js';

const ORIGIN = 'https://radioroam.app';

// Update a page's date when its content changes. Genre pages carry no
// lastmod: their station lists change continuously.
const STATIC_PAGES = [
  { path: '/', lastmod: '2026-12-20' },
  { path: '/privacy', lastmod: '2026-12-22' },
  { path: '/terms', lastmod: '2026-12-20' },
];

export function onRequestGet() {
  const entries = [
    ...STATIC_PAGES.map(({ path, lastmod }) => `  <url><loc>${ORIGIN}${path}</loc><lastmod>${lastmod}</lastmod></url>`),
    ...GENRES.map(genre => `  <url><loc>${ORIGIN}/radio/${genre.slug}</loc></url>`),
  ];
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    `${entries.join('\n')}\n</urlset>\n`;
  return new Response(xml, {
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': 'public, max-age=3600',
    },
  });
}

export const onRequestHead = onRequestGet;
