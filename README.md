# Radio Roam

Radio Roam is a web-based live radio player with an iPod-inspired interface. It uses [TuneIn](https://tunein.com/) station discovery, while Cloudflare Pages Functions keep external API requests and stream selection out of the browser.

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
- An internet connection for TuneIn data, station artwork, live streams, and Google Fonts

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
or keep in sync. No API key is required. All station data comes from TuneIn.
**Near me** asks for browser location permission; rounded coordinates select the
local feed instead of TuneIn using Cloudflare's server location. If permission is
denied or unavailable, the Pages Function uses Cloudflare's IP-based
`request.cf.latitude`/`longitude` instead.

| Provider endpoint | Purpose |
| --- | --- |
| TuneIn `api.tunein.com/profiles` | Station search |
| TuneIn `opml.radiotime.com/Browse.ashx?c=<category>` | Genre listings behind the music, talk, and sports buttons |
| TuneIn `api.tunein.com/categories/local?latlon=<lat,lon>` | Stations around the listener's permitted location |
| TuneIn `opml.radiotime.com/Tune.ashx` | Lazily resolve the selected station's stream candidates |

TuneIn discovery uses `profiles?fullTextSearch=true&filter=s&version=1.3`, which
returns structured station entries rather than a mixture of stations, shows, and
podcasts. Only live, free, playable station entries are included. Searches pass
the listener's Cloudflare IP location rounded to whole degrees as `latlon`;
without it TuneIn answers requests from Cloudflare's network with only a handful
of results. **Near me**
instead uses `categories/local` with coordinates rounded to two decimal places
(roughly one kilometer). The browser requests location access only after the
listener selects that category, and exact GPS coordinates never leave the browser.
Stream URLs are not fetched during search; the resolver calls `Tune.ashx` only
after selection. Station IDs have the form `tunein-s<id>`; favorites saved from
the former Radio-Browser directory can no longer be played. These TuneIn
interfaces are undocumented and may change or become unavailable.

## Usage

Radio Roam loads music stations when it starts. Select a category or enter a search, then choose a station to begin playback. The click wheel controls playback, station navigation, search focus, and volume. Use the heart button to save the current station and the **Favorites** button to view saved stations.

Favorites remain in the current browser through `localStorage`; they are not synced to a user account.

## API

The Pages Functions expose these endpoints to the frontend:

| Endpoint | Description |
| --- | --- |
| `GET /` | Serve the player interface, with genre links generated from `functions/_lib/genres.js` |
| `GET /sitemap.xml` | Sitemap generated from the static pages and `functions/_lib/genres.js` |
| `GET /api/search?q=<query>` | Search for radio stations |
| `GET /radio/<genre>` | Genre landing page (e.g. `/radio/jazz`) with server-rendered stations, its own title, description, and structured data |
| `GET /api/browse?category=<category>` | Browse `music`, `talk`, `sports`, or `local` stations; `local` takes optional rounded `lat` and `lon` parameters |
| `GET /api/browse?genre=<genre>` | Stations for one landing-page genre |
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
    ├── _lib/stations.js    # Browsing, caching, and stream resolution
    ├── _lib/tunein.js      # TuneIn discovery and stream metadata
    ├── _lib/genres.js      # Genre landing pages: slugs, TuneIn genre IDs, descriptions
    ├── index.js            # Renders / from index.html with generated genre links
    ├── sitemap.xml.js      # Generates /sitemap.xml
    ├── radio/[genre].js    # Renders /radio/<genre> from index.html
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

- Radio Roam uses TuneIn's undocumented JSON and stream-resolution interfaces without an API key. Changes or outages in that upstream service can affect the app.
- Category listings are cached in memory for ten minutes, searches for one minute, and resolved streams for 30 seconds, so repeated requests do not always re-query upstream services.
- **Near me** requests browser geolocation only after a click. Coordinates are rounded to roughly one kilometer in both the browser and Pages Function before the TuneIn local feed is queried. Without browser permission, Cloudflare's IP-based coordinates are used, rounded the same way. Location is not persisted in browser storage.
- Stream availability and browser codec support vary by station. The app prioritizes HTTPS streams and common MP3, AAC, Ogg, and Opus formats, but some stations may still be unavailable.
- `/api/stream/<id>` unwraps `.pls`/`.m3u` playlists into the stream URL(s) they list before returning them, since a browser can't play a playlist file directly. `.m3u8` is left alone when it looks like a genuine HLS manifest, since that one **is** playable — the client loads `static/vendor/hls.light.min.js` on demand for browsers without native HLS support (Safari has native support and skips it).
- The application applies best-effort per-isolate API limits. Cloudflare deployments should also configure platform rate-limiting rules for globally consistent enforcement across Functions isolates.

## Contributing

Bug reports and pull requests are welcome on [GitHub](https://github.com/PierrunoYT/radioroam.app/issues).

## Contact

Pierre Bruno — [pierrebruno@hotmail.ch](mailto:pierrebruno@hotmail.ch)

## License

Released under the [MIT License](LICENSE).
