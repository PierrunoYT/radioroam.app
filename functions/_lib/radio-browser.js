// Radio-Browser is the primary directory. TuneIn supplements it through the
// same normalized station shape and uses namespaced IDs for lazy playback.
import { getTuneInStreamUrls, searchTuneIn } from './tunein.js';

const HOSTS = [
  'https://all.api.radio-browser.info',
  'https://de1.api.radio-browser.info',
  'https://fi1.api.radio-browser.info',
];
const DEFAULTS = { hidebroken: 'true', order: 'clickcount', reverse: 'true' };
const CACHE_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 6000;
const MAX_CACHE_ENTRIES = 512;
const MAX_RATE_LIMIT_ENTRIES = 4096;
const cache = new Map();
const inFlight = new Map();
const rateLimits = new Map();

export class StationNotFound extends Error {}

async function get(path, params = {}) {
  const query = new URLSearchParams(params).toString();
  const suffix = query ? `?${query}` : '';
  let lastError = new Error('no hosts configured');
  for (const host of HOSTS) {
    try {
      const response = await fetch(`${host}/${path.replace(/^\//, '')}${suffix}`, {
        headers: { 'User-Agent': 'RadioRoam/1.0 (+https://radioroam.app)' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      // A 404 is a definitive answer about the station, not a sick mirror,
      // so don't waste a retry on the next host.
      if (response.status === 404) throw new StationNotFound(path);
      if (!response.ok) throw new Error(`Radio-Browser responded ${response.status}`);
      return await response.json();
    } catch (error) {
      if (error instanceof StationNotFound) throw error;
      lastError = error;
    }
  }
  throw lastError;
}

function toStation(item) {
  const tags = (item.tags || '').split(',').map(tag => tag.trim()).filter(Boolean);
  const location = item.state || item.country;
  // Broadcasters publish the same programme at several bitrates, and
  // Radio-Browser lists each as its own station, so the same name can appear
  // repeatedly. Leading with the quality makes those tellable apart instead
  // of looking like accidental duplicates.
  const quality = [
    item.bitrate ? `${item.bitrate}k` : '',
    (item.codec || '').toUpperCase().replace('UNKNOWN', ''),
  ].filter(Boolean).join(' ');
  const subtext = [quality, tags.slice(0, 2).join(', '), location].filter(Boolean).join(' · ');
  // Prefer url_resolved: `url` may point at a playlist the browser can't read.
  const url = safeRemoteUrl(item.url_resolved || item.url);
  return {
    id: item.stationuuid,
    name: (item.name || 'Unknown station').trim(),
    subtext: subtext || 'Live radio',
    image: safeHttpsUrl(item.favicon),
    formats: item.codec || null,
    bitrate: item.bitrate || null,
    country: item.country || null,
    homepage: safeRemoteUrl(item.homepage),
    votes: item.votes || 0,
    url,
    source: 'radio-browser',
  };
}

async function stations(path, params = {}) {
  const payload = await get(path, { ...DEFAULTS, ...params });
  if (!Array.isArray(payload)) throw new Error('Radio-Browser returned unexpected payload.');
  return payload.filter(item => item?.stationuuid).map(toStation);
}

// Unlike `name` and `state`, Radio-Browser's `country` search param is
// case-sensitive against the stored country name (e.g. "switzerland" matches
// nothing, only "Switzerland" does), so title-case the query before using it.
function titleCase(value) {
  return value.toLowerCase().replace(/(^|\s)(\S)/gu, (_match, space, letter) => space + letter.toUpperCase());
}

// Radio-Browser's /search endpoint ANDs every field together, so a plain
// name search misses stations that only match by country or state (e.g.
// "Lucerne" or "Switzerland" won't surface Swiss stations whose names don't
// contain those words). Query name/country/state independently and merge.
async function searchRadioBrowser(query, limit = 200) {
  const perFieldLimit = limit * 2;
  const settled = await Promise.allSettled([
    stations('json/stations/search', { name: query, limit: perFieldLimit }),
    stations('json/stations/search', { country: titleCase(query), limit: perFieldLimit }),
    stations('json/stations/search', { state: query, limit: perFieldLimit }),
    stations('json/stations/search', { tag: query.toLowerCase(), limit: perFieldLimit }),
  ]);
  // One flaky field query shouldn't sink the whole search; fail only if all do.
  const results = settled.filter(result => result.status === 'fulfilled').map(result => result.value);
  if (!results.length) throw settled[0].reason;
  const merged = [];
  const seen = new Set();
  for (const bucket of results) {
    for (const item of bucket) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
  }
  merged.sort((a, b) => b.votes - a.votes);
  return merged.slice(0, limit);
}

// Round-robin providers so a large result set from one cannot hide the other.
// Exact-name matches across providers collapse to the Radio-Browser entry;
// repeated bitrates within one provider remain distinct.
function mergeStationProviders(buckets, limit) {
  const merged = [];
  const seenIds = new Set();
  const names = new Map();
  const longest = Math.max(0, ...buckets.map(bucket => bucket.length));
  for (let index = 0; index < longest && merged.length < limit; index += 1) {
    for (const bucket of buckets) {
      const item = bucket[index];
      if (!item || seenIds.has(item.id)) continue;
      const source = item.source || 'radio-browser';
      const name = item.name.trim().toLowerCase().replace(/\s+/g, ' ');
      if (names.has(name) && names.get(name) !== source) continue;
      seenIds.add(item.id);
      names.set(name, source);
      merged.push(item);
      if (merged.length >= limit) break;
    }
  }
  return merged;
}

export async function search(query, limit = 200) {
  const settled = await Promise.allSettled([
    searchRadioBrowser(query, limit),
    searchTuneIn(query, Math.min(limit, 80)),
  ]);
  const buckets = settled.filter(result => result.status === 'fulfilled').map(result => result.value);
  if (!buckets.length) throw settled[0].reason;
  return mergeStationProviders(buckets, limit);
}

export function byTag(tag, limit = 60) {
  return stations(`json/stations/bytag/${encodeURIComponent(tag)}`, { limit });
}

export function byCountryCode(code, limit = 60) {
  return stations(`json/stations/bycountrycodeexact/${encodeURIComponent(code)}`, { limit });
}

// Radio-Browser ranks stations by click count, so this endpoint is both how
// you get a fresh URL and how you vote for the station. The URL it returns
// sometimes points at a playlist file rather than raw audio, so unwrap that
// into the direct stream(s) it lists.
export async function getStreamCandidates(stationId) {
  if (stationId.startsWith('tunein-')) {
    const urls = await getTuneInStreamUrls(stationId.slice('tunein-'.length));
    const resolved = [];
    for (const url of urls) {
      for (const candidate of await resolveStreamCandidates(url)) {
        if (!resolved.includes(candidate)) resolved.push(candidate);
        if (resolved.length >= MAX_STREAM_CANDIDATES) return resolved;
      }
    }
    return resolved;
  }

  const data = await get(`json/url/${encodeURIComponent(stationId)}`);
  if (String(data.ok).toLowerCase() !== 'true') return [];
  const url = safeRemoteUrl(data.url);
  return url ? resolveStreamCandidates(url) : [];
}

export function safeRemoteUrl(value, base) {
  if (typeof value !== 'string') return null;
  try {
    const trimmed = value.trim();
    const url = base ? new URL(trimmed, base) : new URL(trimmed);
    return ['http:', 'https:'].includes(url.protocol) && url.hostname ? url.href : null;
  } catch {
    return null;
  }
}

function safeHttpsUrl(value) {
  const url = safeRemoteUrl(value);
  return url && url.startsWith('https://') ? url : null;
}

// `.pls`/`.m3u` playlists point at a stream rather than being one, which a
// plain <audio> element can't play. `.m3u8` is ambiguous: it is also the
// extension HLS uses for its (playable, adaptive-bitrate) manifests, which
// must be left untouched for the client's HLS support to load.
const PLAYLIST_SUFFIXES = ['.pls', '.m3u', '.m3u8'];
const MAX_PLAYLIST_BYTES = 64 * 1024;
const MAX_PLAYLIST_REDIRECTS = 3;
const MAX_PLAYLIST_ENTRIES = 10;
const MAX_PLAYLIST_FETCHES = 5;
const MAX_STREAM_CANDIDATES = 8;
const HLS_MANIFEST_MARKERS = [
  '#EXT-X-STREAM-INF',
  '#EXT-X-TARGETDURATION',
  '#EXT-X-MEDIA-SEQUENCE',
  '#EXT-X-KEY',
];

function playlistSuffix(url) {
  let path;
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    return null;
  }
  return PLAYLIST_SUFFIXES.find(suffix => path.endsWith(suffix)) || null;
}

// Playlist URLs come from third-party station data and are fetched
// server-side, so refuse literal loopback, private and link-local targets.
function isInternalHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    return true;
  }
  if (host.includes(':')) {
    return host === '::1' || host === '::' || /^(fc|fd|fe[89ab])/.test(host) || host.startsWith('::ffff:');
  }
  const octets = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!octets) return false;
  const [a, b] = [Number(octets[1]), Number(octets[2])];
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19));
}

async function fetchPlaylistText(url) {
  try {
    let current = url;
    let response = null;
    for (let redirects = 0; redirects <= MAX_PLAYLIST_REDIRECTS; redirects += 1) {
      if (isInternalHost(new URL(current).hostname)) return null;
      response = await fetch(current, {
        headers: { 'User-Agent': 'RadioRoam/1.0 (+https://radioroam.app)' },
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        response.body?.cancel().catch(() => {});
        if (!location || redirects === MAX_PLAYLIST_REDIRECTS) return null;
        let next;
        try {
          next = safeRemoteUrl(new URL(location, current).href);
        } catch {
          return null;
        }
        if (!next) return null;
        current = next;
        continue;
      }
      break;
    }
    if (!response?.ok || !response.body) return null;
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    while (total < MAX_PLAYLIST_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    reader.cancel().catch(() => {});
    const limit = Math.min(total, MAX_PLAYLIST_BYTES);
    const bytes = new Uint8Array(limit);
    let offset = 0;
    for (const chunk of chunks) {
      const take = Math.min(chunk.length, limit - offset);
      bytes.set(chunk.subarray(0, take), offset);
      offset += take;
      if (offset >= limit) break;
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

function parsePlsEntries(text) {
  return [...text.matchAll(/^File\d+\s*=\s*(.+)$/gim)].map(match => match[1].trim());
}

function parseM3uEntries(text) {
  return text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
}

// Unwrap a `.pls`/`.m3u` playlist into the direct stream(s) it lists.
export async function resolveStreamCandidates(url, depth = 0, budget = { fetches: 0 }) {
  try {
    if (isInternalHost(new URL(url).hostname)) return [];
  } catch {
    return [];
  }
  const suffix = playlistSuffix(url);
  if (depth >= 2 || !suffix || budget.fetches >= MAX_PLAYLIST_FETCHES) return [url];

  budget.fetches += 1;
  const text = await fetchPlaylistText(url);
  if (text === null) return [url];
  if (suffix === '.m3u8' && HLS_MANIFEST_MARKERS.some(marker => text.includes(marker))) return [url];

  const entries = (suffix === '.pls' ? parsePlsEntries(text) : parseM3uEntries(text)).slice(0, MAX_PLAYLIST_ENTRIES);
  const resolved = [];
  for (const entry of entries) {
    const candidate = safeRemoteUrl(entry, url);
    if (!candidate) continue;
    for (const nested of await resolveStreamCandidates(candidate, depth + 1, budget)) {
      if (!resolved.includes(nested)) {
        resolved.push(nested);
        if (resolved.length >= MAX_STREAM_CANDIDATES) return resolved;
      }
    }
  }
  return resolved.length ? resolved : [url];
}

// Tiny time-boxed cache so repeated browsing doesn't hammer the API. This
// lives at module scope, so it's shared across requests handled by the same
// warm isolate and empty again after a cold start - a rough equivalent of
// the Flask app's in-process TTL cache.
export async function cached(key, produce, ttl = CACHE_TTL_MS) {
  const now = Date.now();
  const entry = cache.get(key);
  if (entry && now - entry.at < ttl) return entry.value;
  if (entry) cache.delete(key);
  if (inFlight.has(key)) return inFlight.get(key);

  const pending = (async () => {
    const value = await produce();
    // Don't cache an empty result. Radio-Browser occasionally answers a tag
    // query with nothing, and storing that would leave a category looking
    // broken for the full TTL rather than for one request.
    if (value && (!Array.isArray(value) || value.length)) {
      if (!cache.has(key) && cache.size >= MAX_CACHE_ENTRIES) {
        cache.delete(cache.keys().next().value);
      }
      cache.set(key, { at: Date.now(), value });
    }
    return value;
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, pending);
  return pending;
}

export function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'application/json',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  });
}

// This limits abuse within each warm Pages Functions isolate. A Cloudflare
// rate-limiting rule should also be configured for globally consistent limits.
export function rateLimit(request, scope, limit, windowMs = 60_000) {
  const client = request.headers.get('cf-connecting-ip') || 'unknown';
  const key = `${scope}:${client}`;
  const now = Date.now();
  let entry = rateLimits.get(key);
  if (!entry || now - entry.startedAt >= windowMs) {
    entry = { count: 0, startedAt: now };
    if (!rateLimits.has(key) && rateLimits.size >= MAX_RATE_LIMIT_ENTRIES) {
      for (const [existingKey, existing] of rateLimits) {
        if (now - existing.startedAt >= windowMs) rateLimits.delete(existingKey);
      }
      if (rateLimits.size >= MAX_RATE_LIMIT_ENTRIES) {
        rateLimits.delete(rateLimits.keys().next().value);
      }
    }
    rateLimits.set(key, entry);
  }
  entry.count += 1;
  if (entry.count <= limit) return null;

  const retryAfter = Math.max(1, Math.ceil((windowMs - (now - entry.startedAt)) / 1000));
  return jsonResponse(
    { error: 'Too many requests. Please try again shortly.' },
    429,
    { 'retry-after': String(retryAfter) },
  );
}

export async function apiResponse(action, headers = {}) {
  try {
    const result = await action();
    if (result instanceof Response) return result;
    return jsonResponse(result, 200, headers);
  } catch (error) {
    if (error instanceof StationNotFound) {
      return jsonResponse({ error: 'That station is no longer listed.' }, 404);
    }
    return jsonResponse({ error: 'Station directories are unavailable right now.' }, 502);
  }
}

// Prefer Cloudflare's geolocated country for the listener's IP, falling back
// to the highest-weighted BCP 47 region subtag in Accept-Language (e.g. local
// dev where request.cf.country is absent).
export function listenerCountryCode(request) {
  const cfCountry = request.cf?.country;
  if (typeof cfCountry === 'string' && /^[A-Z]{2}$/i.test(cfCountry)) {
    const code = cfCountry.toUpperCase();
    if (code !== 'XX' && code !== 'T1') return code;
  }

  const header = request.headers.get('accept-language') || '';
  const ranked = header
    .split(',')
    .map((part, index) => {
      const [rawTag, ...params] = part.split(';');
      const tag = rawTag.trim().replace(/_/g, '-');
      let q = 1;
      for (const param of params) {
        const match = param.trim().match(/^q=([0-9.]+)$/i);
        if (match) q = Number(match[1]);
      }
      return { tag, q: Number.isFinite(q) ? q : 0, index };
    })
    .filter(item => item.tag && item.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);

  for (const { tag } of ranked) {
    try {
      const region = new Intl.Locale(tag).region;
      if (region && /^[A-Z]{2}$/.test(region)) return region;
    } catch {
      // Ignore malformed language tags.
    }
  }
  return null;
}

// Each category maps to the Radio-Browser tags that best represent it.
// Results for every tag are interleaved so a category isn't dominated by one
// genre.
export const CATEGORY_TAGS = {
  music: ['pop', 'rock', 'jazz', 'electronic', 'classical', 'hip hop'],
  talk: ['talk', 'news', 'public radio', 'comedy'],
  sports: ['sports', 'football', 'basketball'],
};

async function browseRadioBrowserCategory(category, request) {
  if (category === 'local') {
    const code = listenerCountryCode(request);
    return code ? byCountryCode(code) : [];
  }

  const tags = CATEGORY_TAGS[category];
  const settled = await Promise.allSettled(tags.map(tag => byTag(tag, 15)));
  const buckets = settled.filter(result => result.status === 'fulfilled').map(result => result.value);
  if (!buckets.length) throw settled[0].reason;
  const merged = [];
  const seen = new Set();
  const longest = Math.max(0, ...buckets.map(bucket => bucket.length));
  // Round-robin the per-tag results so the list stays varied.
  for (let index = 0; index < longest; index += 1) {
    for (const bucket of buckets) {
      const item = bucket[index];
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

async function browseTuneInCategory(category) {
  const tags = CATEGORY_TAGS[category] || [];
  const settled = await Promise.allSettled(tags.map(tag => searchTuneIn(tag, 10)));
  const buckets = settled.filter(result => result.status === 'fulfilled').map(result => result.value);
  if (!buckets.length) throw settled[0].reason;
  return mergeStationProviders(buckets, 40);
}

export async function browseCategory(category, request) {
  // TuneIn localizes from the server IP, which would be Cloudflare's location
  // rather than the listener's, so Near me stays on country-filtered RB data.
  if (category === 'local') return browseRadioBrowserCategory(category, request);

  const settled = await Promise.allSettled([
    browseRadioBrowserCategory(category, request),
    browseTuneInCategory(category),
  ]);
  const buckets = settled.filter(result => result.status === 'fulfilled').map(result => result.value);
  if (!buckets.length) throw settled[0].reason;
  return mergeStationProviders(buckets, 120);
}
