// TuneIn discovery uses its structured JSON profiles API. Stream resolution is
// deliberately lazy so searches make one upstream request, not one per station.
const API_URL = 'https://api.tunein.com/profiles';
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
    subtext: [subtitle || description || 'Live radio', 'TuneIn'].join(' · '),
    image: secureImage(item.Image),
    formats: null,
    bitrate: null,
    country: null,
    homepage: safeRemoteUrl(item.Actions?.Share?.ShareUrl),
    votes: Number(item.Actions?.Follow?.FollowerCount) || 0,
    url: null,
    source: 'tunein',
  };
}

function collectStations(items, output, depth = 0) {
  if (!Array.isArray(items) || depth > 3) return;
  for (const item of items) {
    const station = toStation(item);
    if (station) output.push(station);
    if (Array.isArray(item?.Children)) collectStations(item.Children, output, depth + 1);
  }
}

export async function searchTuneIn(query, limit = 60) {
  const payload = await getJson(API_URL, {
    fullTextSearch: 'true',
    filter: 's',
    version: '1.3',
    query,
    limit: String(Math.max(1, Math.min(limit, 100))),
  });
  const stations = [];
  collectStations(payload?.Items, stations);
  stations.sort((a, b) => b.votes - a.votes);
  return stations.slice(0, limit);
}

export async function getTuneInStreamUrls(stationId) {
  if (!/^s\d+$/.test(stationId)) return [];
  const payload = await getJson(TUNE_URL, {
    id: stationId,
    formats: 'mp3,aac,ogg,hls',
    render: 'json',
    itemUrlScheme: 'secure',
  });
  if (!Array.isArray(payload?.body)) return [];

  return payload.body
    .filter(item => item?.element === 'audio' && SUPPORTED_MEDIA.has(String(item.media_type || '').toLowerCase()))
    .map(item => ({
      url: safeRemoteUrl(item.url),
      reliability: Number(item.reliability) || 0,
      bitrate: Number(item.bitrate) || 0,
    }))
    .filter(item => item.url)
    .sort((a, b) => {
      const secureDifference = Number(b.url.startsWith('https://')) - Number(a.url.startsWith('https://'));
      return secureDifference || b.reliability - a.reliability || b.bitrate - a.bitrate;
    })
    .map(item => item.url);
}
