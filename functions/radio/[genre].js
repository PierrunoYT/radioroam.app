// /radio/<genre> landing pages: the player shell from index.html with
// genre-specific metadata and a server-rendered station list, so crawlers
// see real station names and listeners can play straight away.
import { GENRES_BY_SLUG } from '../_lib/genres.js';
import { browseGenre, cached } from '../_lib/stations.js';

const ORIGIN = 'https://radioroam.app';
const MAX_JSON_LD_STATIONS = 30;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
}

// JSON inside <script> must not be able to close the element.
function scriptJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

function safeImageUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

// Mirrors stationNode() in static/app.js so the client re-render is seamless.
function stationHtml(station, index) {
  const name = String(station.name || 'Unknown station');
  const imageUrl = safeImageUrl(station.image);
  let image;
  if (imageUrl) {
    image = `<img class="station-image" src="${escapeHtml(imageUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
  } else {
    let hash = 0;
    for (const character of name) hash = (hash * 31 + character.codePointAt(0)) % 360;
    const letter = ([...name.trim()][0] || '?').toUpperCase();
    image = `<span class="station-image station-initial" style="--tile-hue: ${hash}">${escapeHtml(letter)}</span>`;
  }
  const meta = String(station.subtext || station.formats || 'Live radio');
  return `<button class="station" type="button" data-index="${index}">${image}` +
    `<span class="station-copy"><span class="station-name">${escapeHtml(name)}</span>` +
    `<span class="station-meta">${escapeHtml(meta)}</span></span>` +
    '<span class="station-play" aria-hidden="true">▶</span></button>';
}

function jsonLd(genre, url, title, stations) {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': `${url}#page`,
        url,
        name: title,
        description: genre.description,
        isPartOf: { '@id': `${ORIGIN}/#website` },
        breadcrumb: { '@id': `${url}#breadcrumb` },
        mainEntity: {
          '@type': 'ItemList',
          name: `${genre.name} radio stations`,
          numberOfItems: stations.length,
          itemListElement: stations.slice(0, MAX_JSON_LD_STATIONS).map((station, index) => ({
            '@type': 'ListItem',
            position: index + 1,
            name: station.name,
          })),
        },
      },
      {
        '@type': 'BreadcrumbList',
        '@id': `${url}#breadcrumb`,
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Radio Roam', item: `${ORIGIN}/` },
          { '@type': 'ListItem', position: 2, name: `${genre.name} radio`, item: url },
        ],
      },
      { '@type': 'WebSite', '@id': `${ORIGIN}/#website`, name: 'Radio Roam', url: `${ORIGIN}/` },
    ],
  };
}

export async function onRequestGet({ params, request, env }) {
  const genre = GENRES_BY_SLUG.get(String(params.genre).toLowerCase());
  if (!genre) {
    const notFound = await env.ASSETS.fetch(new URL('/404.html', request.url));
    return new Response(notFound.body, { status: 404, headers: notFound.headers });
  }

  // An upstream failure still serves the page; the client then fetches the
  // genre itself through /api/browse.
  let stations = [];
  try {
    stations = await cached(`genre:${genre.slug}`, () => browseGenre(genre.slug));
  } catch {
    stations = [];
  }

  const url = `${ORIGIN}/radio/${genre.slug}`;
  const label = `${genre.name} radio`;
  const title = `${label} — Listen Live Online for Free | Radio Roam`;
  const count = `${stations.length} ${stations.length === 1 ? 'station' : 'stations'}`;
  const listHtml = stations.length
    ? stations.map(stationHtml).join('')
    : '<div class="loading-state"><span></span><span></span><span></span></div>';
  const setContent = content => ({ element: element => element.setAttribute('content', content) });
  const embedded = `<script type="application/json" id="initial-stations" data-genre="${escapeHtml(genre.slug)}" ` +
    `data-title="${escapeHtml(label)}">${stations.length ? scriptJson(stations) : ''}</script>`;

  const shell = await env.ASSETS.fetch(new URL('/', request.url));
  const page = new HTMLRewriter()
    .on('title', { element: element => element.setInnerContent(title) })
    .on('meta[name="description"]', setContent(genre.description))
    .on('link[rel="canonical"]', { element: element => element.setAttribute('href', url) })
    .on('meta[property="og:url"]', setContent(url))
    .on('meta[property="og:title"]', setContent(title))
    .on('meta[property="og:description"]', setContent(genre.description))
    .on('meta[name="twitter:title"]', setContent(title))
    .on('meta[name="twitter:description"]', setContent(genre.description))
    .on('script[type="application/ld+json"]', {
      element: element => element.setInnerContent(scriptJson(jsonLd(genre, url, title, stations)), { html: true }),
    })
    .on('.intro .eyebrow', { element: element => element.setInnerContent(`${genre.group} · Live now`) })
    .on('.intro h1', {
      element: element => element.setInnerContent(`${escapeHtml(label)},<br><em>live from everywhere.</em>`, { html: true }),
    })
    .on('.intro .lede', { element: element => element.setInnerContent(genre.description) })
    .on('.category', {
      element: element => {
        element.setAttribute('class', 'category');
        element.setAttribute('aria-pressed', 'false');
      },
    })
    .on('#results-title', { element: element => element.setInnerContent(label) })
    .on('#results-count', { element: element => element.setInnerContent(stations.length ? count : '') })
    .on('#station-list', { element: element => element.setInnerContent(listHtml, { html: true }) })
    .on(`a.genre-link[href="/radio/${genre.slug}"]`, {
      element: element => element.setAttribute('aria-current', 'page'),
    })
    .on('script[src^="/static/app.js"]', { element: element => element.before(embedded, { html: true }) })
    .transform(shell);

  const headers = new Headers(page.headers);
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.set('cache-control', 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400');
  return new Response(page.body, { status: 200, headers });
}

// Crawlers and link checkers often probe with HEAD; the runtime drops the body.
export const onRequestHead = onRequestGet;
