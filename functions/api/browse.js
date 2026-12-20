import {
  apiResponse,
  browseCategory,
  browseGenre,
  cached,
  jsonResponse,
  rateLimit,
} from '../_lib/stations.js';
import { GENRES_BY_SLUG } from '../_lib/genres.js';

const CATEGORIES = new Set(['music', 'talk', 'sports', 'local']);

export async function onRequestGet({ request }) {
  const limited = rateLimit(request, 'browse', 60);
  if (limited) return limited;

  const url = new URL(request.url);
  const genre = url.searchParams.get('genre');
  if (genre !== null) {
    if (!GENRES_BY_SLUG.has(genre)) return jsonResponse({ error: 'Unknown genre.' }, 400);
    return apiResponse(
      () => cached(`genre:${genre}`, () => browseGenre(genre)),
      { 'cache-control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' },
    );
  }
  const category = (url.searchParams.get('category') || 'music').toLowerCase();
  if (!CATEGORIES.has(category)) return jsonResponse({ error: 'Unknown category.' }, 400);

  let location = null;
  if (category === 'local') {
    let rawLatitude = url.searchParams.get('lat');
    let rawLongitude = url.searchParams.get('lon');
    // Without browser location, fall back to Cloudflare's approximate
    // IP-based position for the listener.
    if (!rawLatitude?.trim() || !rawLongitude?.trim()) {
      rawLatitude = request.cf?.latitude;
      rawLongitude = request.cf?.longitude;
    }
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
