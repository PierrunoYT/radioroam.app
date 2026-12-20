import {
  apiResponse,
  browseCategory,
  cached,
  jsonResponse,
  rateLimit,
} from '../_lib/radio-browser.js';

const CATEGORIES = new Set(['music', 'talk', 'sports', 'local']);

export async function onRequestGet({ request }) {
  const limited = rateLimit(request, 'browse', 60);
  if (limited) return limited;

  const url = new URL(request.url);
  const category = (url.searchParams.get('category') || 'music').toLowerCase();
  if (!CATEGORIES.has(category)) return jsonResponse({ error: 'Unknown category.' }, 400);

  let location = null;
  if (category === 'local') {
    const rawLatitude = url.searchParams.get('lat');
    const rawLongitude = url.searchParams.get('lon');
    if (!rawLatitude?.trim() || !rawLongitude?.trim()) {
      return jsonResponse({ error: 'Allow location access to find nearby stations.' }, 400);
    }
    const latitude = Number(rawLatitude);
    const longitude = Number(rawLongitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
        Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      return jsonResponse({ error: 'Invalid location coordinates.' }, 400);
    }
    // About one kilometer is precise enough for local radio and avoids sending
    // or caching a listener's exact GPS position.
    location = {
      latitude: Number(latitude.toFixed(2)),
      longitude: Number(longitude.toFixed(2)),
    };
  }

  const locationKey = location ? `${location.latitude},${location.longitude}` : '';
  const key = `browse:${category}:${locationKey}`;
  const headers = category === 'local'
    ? { 'cache-control': 'private, no-store' }
    : { 'cache-control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' };
  return apiResponse(() => cached(key, () => browseCategory(category, location)), headers);
}
