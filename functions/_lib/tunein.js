// Search and the local feed use TuneIn's structured JSON API; categories use
// the OPML browse tree. Streams resolve lazily.
const API_URL = 'https://api.tunein.com/profiles';
const LOCAL_URL = 'https://api.tunein.com/categories/local';
const BROWSE_URL = 'https://opml.radiotime.com/Browse.ashx';
const TUNE_URL = 'https://opml.radiotime.com/Tune.ashx';
const FETCH_TIMEOUT_MS = 6000;
const SUPPORTED_MEDIA = new Set(['mp3', 'aac', 'ogg', 'opus', 'hls']);

function safeRemoteUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    return ['http:', 'https:'].includes(url.protocol) && url.hostname ? url.href : null;
  } catch {
    return null;
  }
}

function secureImage(value) {
  const raw = safeRemoteUrl(value);
  if (!raw) return null;
  const url = new URL(raw);
  if (url.hostname.endsWith('.tunein.com')) url.protocol = 'https:';
  return url.protocol === 'https:' ? url.href : null;
}

async function getJson(url, params) {
  const target = new URL(url);
  target.search = new URLSearchParams(params).toString();
  const response = await fetch(target, {
    headers: { 'User-Agent': 'RadioRoam/1.0 (+https://radioroam.app)' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`TuneIn responded ${response.status}`);
  return response.json();
}

function toStation(item) {
  const play = item?.Actions?.Play;
  if (item?.Type !== 'Station' || !/^s\d+$/.test(item.GuideId || '') ||
      play?.CanPlay !== true || play?.IsLive !== true || play?.SubscriptionRequired !== false) {
    return null;
  }

  const description = typeof item.Description === 'string' ? item.Description.trim() : '';
  const subtitle = typeof item.Subtitle === 'string' ? item.Subtitle.trim() : '';
  return {
    id: `tunein-${item.GuideId}`,
    name: String(item.Title || item.AccessibilityTitle || 'Unknown station').trim(),
    subtext: subtitle || description || 'Live radio',
    image: secureImage(item.Image),
    formats: null,
    bitrate: null,
    country: null,
    homepage: safeRemoteUrl(item.Actions?.Share?.ShareUrl),
    votes: Number(item.Actions?.Follow?.FollowerCount) || 0,
    url: null,
  };
}

function toOpmlStation(item) {
  if (item?.item !== 'station' || item?.type !== 'audio' || !/^s\d+$/.test(item.guide_id || '')) {
    return null;
  }
  const subtext = typeof item.subtext === 'string' ? item.subtext.trim() : '';
  return {
    id: `tunein-${item.guide_id}`,
    name: String(item.text || 'Unknown station').trim(),
    subtext: subtext || 'Local radio',
    image: secureImage(item.image),
    formats: item.formats || null,
    bitrate: Number(item.bitrate) || null,
    country: null,
    homepage: null,
    votes: 0,
    url: null,
  };
}

function collectStations(items, output, normalize, depth = 0) {
  if (!Array.isArray(items) || depth > 3) return;
  for (const item of items) {
    const station = normalize(item);
    if (station) output.push(station);
    const children = item?.Children || item?.children;
    if (Array.isArray(children)) collectStations(children, output, normalize, depth + 1);
  }
}

export async function searchTuneIn(query, location = null, limit = 60) {
  const params = {
    fullTextSearch: 'true',
    filter: 's',
    version: '1.3',
    query,
    limit: String(Math.max(1, Math.min(limit, 100))),
  };
  if (location) params.latlon = `${location.latitude},${location.longitude}`;
  const payload = await getJson(API_URL, params);
  const stations = [];
  // Keep TuneIn's relevance order; sorting by followers buried exact matches.
  collectStations(payload?.Items, stations, toStation);
  return stations.slice(0, limit);
}

export async function getTuneInLocalStations(latitude, longitude) {
  const payload = await getJson(LOCAL_URL, {
    latlon: `${latitude},${longitude}`,
    version: '1.3',
  });
  // Same item shape as search, so the live/free/playable filter applies too.
  const stations = [];
  collectStations(payload?.Items, stations, toStation);
  return stations;
}

// Stations of one TuneIn genre or curated list (`g…`/`c…` guide ID), reading
// up to `pages` pages of the OPML browse tree.
export async function getTuneInGenreStations(id, pages = 2) {
  const stations = [];
  let params = { id, filter: 's', render: 'json' };
  for (let page = 0; page < pages; page += 1) {
    const payload = await getJson(BROWSE_URL, params);
    // TuneIn leads genre pages with a "Local Stations" group chosen by the
    // requester's IP, which is Cloudflare's, not the listener's. Skip it.
    const body = (Array.isArray(payload?.body) ? payload.body : []).filter(item => item?.key !== 'local');
    collectStations(body, stations, toOpmlStation);
    // The "More Stations" link, top-level or inside a group, names the list
    // and offset of the next page; it may point at a curated `c…` list.
    const nextUrl = safeRemoteUrl(findNextStations(body)?.URL);
    if (!nextUrl) break;
    const next = new URL(nextUrl).searchParams;
    if (!/^[cg]\d+$/.test(next.get('id') || '') || !/^\d+$/.test(next.get('offset') || '')) break;
    params = { id: next.get('id'), filter: 's', offset: next.get('offset'), render: 'json' };
  }
  const seen = new Set();
  return stations.filter(station => !seen.has(station.id) && seen.add(station.id));
}

function findNextStations(items, depth = 0) {
  if (!Array.isArray(items) || depth > 2) return null;
  for (const item of items) {
    if (item?.key === 'nextStations') return item;
    const nested = findNextStations(item?.children, depth + 1);
    if (nested) return nested;
  }
  return null;
}

// TuneIn's top-level music/talk/sports pages list curated genre links. Fetch
// the first few and return one station list per genre for interleaving.
// 12 genres × up to 2 pages + the index stays at 25 subrequests, well under
// the Workers free-plan limit of 50 per invocation.
export async function getTuneInCategoryStations(category, genres = 12) {
  const index = await getJson(BROWSE_URL, { c: category, filter: 's', render: 'json' });
  const ids = (Array.isArray(index?.body) ? index.body : [])
    .filter(item => item?.type === 'link' && /^[cg]\d+$/.test(item.guide_id || ''))
    .slice(0, genres)
    .map(item => item.guide_id);
  const settled = await Promise.allSettled(ids.map(id => getTuneInGenreStations(id)));
  const buckets = settled.filter(result => result.status === 'fulfilled').map(result => result.value);
  if (ids.length && !buckets.length) throw settled[0].reason;
  return buckets;
}

export async function getTuneInStreamUrls(stationId) {
  if (!/^s\d+$/.test(stationId)) return [];
  const payload = await getJson(TUNE_URL, {
    id: stationId,
    formats: [...SUPPORTED_MEDIA].join(','),
    render: 'json',
    itemUrlScheme: 'secure',
  });
  if (!Array.isArray(payload?.body)) return [];

  return payload.body
    .filter(item => item?.element === 'audio' && SUPPORTED_MEDIA.has(String(item.media_type || '').toLowerCase()))
    .map(item => ({
      url: safeRemoteUrl(item.url),
      // Non-direct URLs are playlists even when the path has no file suffix.
      playlist: item.is_direct === false && ['pls', 'm3u'].includes(item.playlist_type)
        ? `.${item.playlist_type}`
        : null,
      reliability: Number(item.reliability) || 0,
      bitrate: Number(item.bitrate) || 0,
    }))
    // Unknown or unavailable stations get a "not compatible" announcement
    // clip from TuneIn's CMS instead of an error; treat that as no stream.
    .filter(item => item.url && !item.url.includes('cdn-cms.tunein.com/service/Audio/'))
    .sort((a, b) => {
      const secureDifference = Number(b.url.startsWith('https://')) - Number(a.url.startsWith('https://'));
      return secureDifference || b.reliability - a.reliability || b.bitrate - a.bitrate;
    })
    .map(({ url, playlist }) => ({ url, playlist }));
}
