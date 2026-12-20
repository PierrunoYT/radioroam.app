# Radio Roam

Radio Roam is a web-based live radio player with an iPod-inspired interface. It combines the [Radio-Browser](https://www.radio-browser.info/) community directory with [TuneIn](https://tunein.com/) station discovery, while Cloudflare Pages Functions keep external API requests and stream selection out of the browser.

## Features

- Search by station, city, show, artist, or genre
- Browse music, talk, sports, and nearby stations
- Play, pause, mute, adjust volume, and move between stations
- Fall back through multiple stream URLs when a station's first signal fails
- Resolve `.pls`/`.m3u` playlist URLs into their direct streams server-side, and play `.m3u8` HLS streams client-side via [hls.js](https://github.com/video-dev/hls.js) where the browser lacks native support
- Save favorite stations in browser local storage
- Responsive interface with reduced-motion support

## Requirements

- Node.js and npm (for the Wrangler CLI)
- An internet connection for Radio-Browser and TuneIn data, station artwork, live streams, and Google Fonts

## Getting started

```bash
git clone https://github.com/PierrunoYT/radioroam.app.git
cd radioroam.app
npm install
npm run dev
```

Open the local URL Wrangler prints (usually [http://localhost:8788](http://localhost:8788)).

## Station data

Station data is retrieved at request time — there is nothing to download, build,
or keep in sync. No API key is required. Radio-Browser is the primary directory;
TuneIn supplements search and the music, talk, and sports categories. Results
from both providers are interleaved, and exact-name matches across providers are
deduplicated. **Near me** is TuneIn-only and asks for browser location permission;
rounded coordinates select the local feed instead of TuneIn using Cloudflare's
server location.

| Provider endpoint | Purpose |
| --- | --- |
| Radio-Browser `/json/stations/search` | Search by station name, country, state, or tag |
| Radio-Browser `/json/stations/bytag/<tag>` | Genre listings behind the category buttons |
| Radio-Browser `/json/url/<uuid>` | Resolve a station's current stream URL |
| TuneIn `api.tunein.com/profiles` | Structured JSON station discovery and playability metadata |
| TuneIn `opml.radiotime.com/Browse.ashx?c=local&latlon=<lat,lon>` | Stations around the listener's permitted location |
| TuneIn `opml.radiotime.com/Tune.ashx` | Lazily resolve the selected station's stream candidates |

Radio-Browser requests go to the `all.api.radio-browser.info` round-robin
address, falling back to a named mirror if that hands out a host that is down.
Results are requested with `hidebroken=true` so stations failing its health
checks are excluded, and ordered by `clickcount` so well-known stations surface
first. `/json/url/<uuid>` also registers the play used for Radio-Browser ranking.

TuneIn discovery uses `profiles?fullTextSearch=true&filter=s&version=1.3`, which
returns structured station entries rather than a mixture of stations, shows, and
podcasts. Only live, free, playable station entries are included. **Near me**
instead uses `Browse.ashx?c=local` with coordinates rounded to two decimal places
(roughly one kilometer). The browser requests location access only after the
listener selects that category, and exact GPS coordinates never leave the browser.
Stream URLs are not fetched during search; the resolver calls `Tune.ashx` only
after selection. TuneIn IDs are namespaced as `tunein-s<id>` so they remain distinct from
Radio-Browser UUIDs, including in saved favorites. These TuneIn interfaces are
undocumented and may change or become unavailable; either provider can fail
without preventing results from the other.

## Usage

Radio Roam loads music stations when it starts. Select a category or enter a search, then choose a station to begin playback. The click wheel controls playback, station navigation, search focus, and volume. Use the heart button to save the current station and the **Favorites** button to view saved stations.

Favorites remain in the current browser through `localStorage`; they are not synced to a user account.

## API

The Pages Functions expose these endpoints to the frontend:

| Endpoint | Description |
| --- | --- |
| `GET /` | Serve the player interface |
| `GET /api/search?q=<query>` | Search for radio stations |
| `GET /api/browse?category=<category>` | Browse `music`, `talk`, `sports`, or `local` stations; `local` requires rounded `lat` and `lon` parameters |
| `GET /api/stream/<station_id>` | Resolve ordered stream candidates for a station |

API failures are returned as JSON with an `error` field. Invalid input returns `400`, unknown or unplayable stations return `404`, upstream failures return `502`, and upstream timeouts return `504`.

## Project structure

```text
radioroam.app/
├── public/                 # Cloudflare Pages build output
│   ├── index.html          # Main player page
│   ├── privacy.html, terms.html, 404.html
│   ├── _headers            # CSP and security headers
│   └── static/
│       ├── app.css         # Responsive player styling
│       ├── app.js          # Search, playback, and favorites behavior
│       └── vendor/hls.light.min.js  # hls.js, loaded on demand for HLS-only stations
└── functions/              # Cloudflare Pages Functions
    ├── _lib/radio-browser.js  # Provider aggregation, caching, and stream resolution
    ├── _lib/tunein.js      # TuneIn discovery and stream metadata
    └── api/
        ├── search.js
        ├── browse.js
        └── stream/[station_id].js
```

## Deploying to Cloudflare Pages

`public/` holds the static site and `functions/api/*` implements the three
JSON endpoints as Pages Functions.

When connecting the GitHub repo in the Cloudflare dashboard's "Set up builds
and deployments" screen, use:

| Setting | Value |
| --- | --- |
| Framework preset | `None` |
| Build command | *(leave empty)* |
| Build output directory | `public` |
| Root directory | *(leave default)* |

No build step is needed — the output directory is already checked into the
repo. Cloudflare automatically picks up the `functions/` folder at the repo
root and serves `/api/search`, `/api/browse`, and `/api/stream/<id>` from it.

Pages serves `privacy.html` at `/privacy` on its own and 308-redirects the
`.html` URL to the extensionless one, so no `_redirects` rules are needed for
those pages — adding a `/privacy /privacy.html 200` rewrite makes the two
rules fight each other and produces a redirect loop. `public/404.html` is
picked up automatically for unmatched paths, and `public/_headers` sets the
CSP and related security headers.

## Notes

- Radio Roam uses the public Radio-Browser API and TuneIn's undocumented JSON and stream-resolution interfaces without an API key. Changes or outages in either upstream service can affect its results; provider failures are isolated where possible.
- Category listings are cached in memory for ten minutes, searches for one minute, and resolved streams for 30 seconds, so repeated requests do not always re-query upstream services.
- **Near me** requests browser geolocation only after a click. Coordinates are rounded to roughly one kilometer in both the browser and Pages Function before the TuneIn local feed is queried. No language- or IP-based country fallback is used, and location is not persisted in browser storage.
- Stream availability and browser codec support vary by station. The app prioritizes HTTPS streams and common MP3, AAC, Ogg, and Opus formats, but some stations may still be unavailable.
- `/api/stream/<id>` unwraps `.pls`/`.m3u` playlists into the stream URL(s) they list before returning them, since a browser can't play a playlist file directly. `.m3u8` is left alone when it looks like a genuine HLS manifest, since that one **is** playable — the client loads `static/vendor/hls.light.min.js` on demand for browsers without native HLS support (Safari has native support and skips it).
- The application applies best-effort per-isolate API limits. Cloudflare deployments should also configure platform rate-limiting rules for globally consistent enforcement across Functions isolates.

## Contributing

Bug reports and pull requests are welcome on [GitHub](https://github.com/PierrunoYT/radioroam.app/issues).

## Contact

Pierre Bruno — [pierrebruno@hotmail.ch](mailto:pierrebruno@hotmail.ch)

## License

Released under the [MIT License](LICENSE).
