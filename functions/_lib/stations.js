// TuneIn is the station directory. This module holds provider-neutral pieces:
// stream resolution, caching, rate limiting, and JSON responses.
import { GENRES_BY_SLUG } from './genres.js';
import {
  getTuneInCategoryStations,
  getTuneInGenreStations,
  getTuneInLocalStations,
  getTuneInStreamUrls,
  searchTuneIn,
} from './tunein.js';

const CACHE_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 6000;
const MAX_CACHE_ENTRIES = 512;
const MAX_RATE_LIMIT_ENTRIES = 4096;
const cache = new Map();
const inFlight = new Map();
const rateLimits = new Map();

export class StationNotFound extends Error {}

// Round-robin buckets so one large bucket cannot crowd out the others.
function interleave(buckets, limit) {
  const merged = [];
  const seen = new Set();
  const longest = Math.max(0, ...buckets.map(bucket => bucket.length));
  for (let index = 0; index < longest && merged.length < limit; index += 1) {
    for (const bucket of buckets) {
      const item = bucket[index];
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      merged.push(item);
      if (merged.length >= limit) break;
    }
  }
  return merged;
}

export function search(query, location = null, limit = 100) {
  return searchTuneIn(query, location, limit);
}

// TuneIn's stream URLs sometimes point at a playlist file rather than raw
// audio, so unwrap that into the direct stream(s) it lists.
export async function getStreamCandidates(stationId) {
  // IDs saved before TuneIn became the only directory can't be resolved.
  if (!stationId.startsWith('tunein-')) throw new StationNotFound(stationId);
  const urls = await getTuneInStreamUrls(stationId.slice('tunein-'.length));
  const resolved = [];
  // One budget for the whole station keeps playlist fetches bounded no matter
  // how many URLs TuneIn returns.
  const budget = { fetches: 0 };
  for (const { url, playlist } of urls.slice(0, MAX_STREAM_CANDIDATES)) {
    for (const candidate of await resolveStreamCandidates(url, 0, budget, playlist)) {
      if (!resolved.includes(candidate)) resolved.push(candidate);
      if (resolved.length >= MAX_STREAM_CANDIDATES) return resolved;
    }
  }
  return resolved;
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
    // `::…` covers loopback, unspecified, IPv4-mapped and IPv4-compatible
    // forms; NAT64 and 6to4 prefixes can also embed an internal IPv4 address.
    return host.startsWith('::') || /^(fc|fd|fe[89ab])/.test(host) ||
      host.startsWith('64:ff9b:') || host.startsWith('2002:');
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
// `playlistHint` marks a URL the upstream reported as a playlist when its path
// has no recognizable suffix.
export async function resolveStreamCandidates(url, depth = 0, budget = { fetches: 0 }, playlistHint = null) {
  try {
    if (isInternalHost(new URL(url).hostname)) return [];
  } catch {
    return [];
  }
  const suffix = playlistSuffix(url) || playlistHint;
  if (depth >= 2 || !suffix || budget.fetches >= MAX_PLAYLIST_FETCHES) return [url];

  budget.fetches += 1;
  let text = await fetchPlaylistText(url);
  // TuneIn's itemUrlScheme=secure rewrites playlist URLs to HTTPS even on
  // hosts without a valid certificate. The playlist is only read server-side,
  // so retry it over HTTP; the streams it lists are returned as published.
  if (text === null && url.startsWith('https://') && budget.fetches < MAX_PLAYLIST_FETCHES) {
    budget.fetches += 1;
    text = await fetchPlaylistText(`http://${url.slice('https://'.length)}`);
  }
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
    if (error?.name === 'TimeoutError') {
      return jsonResponse({ error: 'The station directory took too long to respond.' }, 504);
    }
    return jsonResponse({ error: 'The station directory is unavailable right now.' }, 502);
  }
}

export async function browseCategory(category, location) {
  // The route rounds coordinates before calling us.
  if (category === 'local') {
    return getTuneInLocalStations(location.latitude, location.longitude);
  }

  // Genre results are interleaved so a category isn't dominated by one genre.
  return interleave(await getTuneInCategoryStations(category), Infinity);
}

// A single genre behind a /radio/<slug> landing page, up to four pages deep.
export function browseGenre(slug) {
  return getTuneInGenreStations(GENRES_BY_SLUG.get(slug).id, 4);
}
