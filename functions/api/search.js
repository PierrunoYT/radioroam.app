import { apiResponse, cached, jsonResponse, rateLimit, search } from '../_lib/stations.js';

export async function onRequestGet({ request }) {
  const limited = rateLimit(request, 'search', 30);
  if (limited) return limited;

  const query = (new URL(request.url).searchParams.get('q') || '').trim();
  if (!query) return jsonResponse({ error: 'Enter a station, show, or genre.' }, 400);
  if (query.length > 100) {
    return jsonResponse({ error: 'Searches must be 100 characters or fewer.' }, 400);
  }
  // TuneIn trims search results to a handful when it can't place the
  // requester, and Cloudflare's egress IPs don't place. Pass the listener's
  // IP-derived position, rounded to whole degrees (~100 km) so it stays coarse
  // and cache entries are shared across a region.
  const latitude = Math.round(Number(request.cf?.latitude));
  const longitude = Math.round(Number(request.cf?.longitude));
  const location = Number.isFinite(latitude) && Number.isFinite(longitude) && request.cf?.latitude
    ? { latitude, longitude }
    : null;
  const locationKey = location ? `${latitude},${longitude}` : '';
  return apiResponse(
    () => cached(`search:${locationKey}:${query.toLowerCase()}`, () => search(query, location), 60_000),
    { 'cache-control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600' },
  );
}
