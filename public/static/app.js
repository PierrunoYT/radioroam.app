const audio = document.querySelector('#audio');
const ipod = document.querySelector('.ipod');
const list = document.querySelector('#station-list');
const playButton = document.querySelector('#play');
const artwork = document.querySelector('#artwork');
const artworkImage = document.querySelector('#artwork-image');
const favoriteButton = document.querySelector('#favorite-current');
const favoritesNav = document.querySelector('#favorites-button');
const volume = document.querySelector('#volume');
const favoritesKey = 'radio-roam-favorites';
const themeKey = 'radio-roam-theme';
const themeToggle = document.querySelector('#theme-toggle');

let stations = [];
let currentIndex = -1;
let currentStation = null;
let favorites = loadFavorites();
let toastTimer;
let streamCandidates = [];
let streamCandidateIndex = -1;
let shouldBePlaying = false;
let hls = null;
let hlsLoadPromise = null;
let tuneRequest = 0;
// The tuneRequest whose stream is loaded; differs while a tune is in flight.
let loadedRequest = 0;
// The station whose stream is loaded; lags currentStation while tuning.
let loadedStationId = null;
let listRequest = 0;
let showingFavorites = false;

// `.m3u8` HLS streams need MediaSource-based playback; a plain <audio src>
// can't decode the manifest. Safari plays it natively, so hls.js is only
// loaded for browsers (Chrome, Firefox, Edge) that lack that support.
function isHlsUrl(url) {
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.m3u8');
  } catch {
    return false;
  }
}

function loadHlsLibrary() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (!hlsLoadPromise) {
    hlsLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/static/vendor/hls.light.min.js';
      script.onload = () => resolve(window.Hls);
      script.onerror = () => {
        hlsLoadPromise = null;
        reject(new Error('Could not load HLS support.'));
      };
      document.head.append(script);
    });
  }
  return hlsLoadPromise;
}

function teardownHls() {
  if (hls) {
    hls.destroy();
    hls = null;
  }
}

function loadFavorites() {
  try {
    const value = JSON.parse(
      localStorage.getItem(favoritesKey) ||
      localStorage.getItem('radio-player-favorites') ||
      '[]'
    );
    return Array.isArray(value)
      ? value.filter(station => station && typeof station === 'object' && typeof station.id === 'string' && station.id)
      : [];
  } catch {
    return [];
  }
}

function updateThemeToggle() {
  const isDark = document.documentElement.dataset.theme === 'dark';
  themeToggle.setAttribute('aria-pressed', String(isDark));
  themeToggle.setAttribute('aria-label', `Switch to ${isDark ? 'light' : 'dark'} mode`);
  document.querySelector('meta[name="theme-color"]').content = isDark ? '#171716' : '#e9e6e1';
}

themeToggle.addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem(themeKey, theme); } catch { /* storage unavailable */ }
  updateThemeToggle();
});
updateThemeToggle();

function safeRemoteUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function safeImageUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

// Around a third of stations publish no artwork, so build a stable stand-in
// from the name: its first character over a hue derived from the whole string,
// which keeps the same station the same color every time it's listed.
function initialTile(name = '') {
  name = String(name);
  const letter = [...name.trim()][0] || '?';
  let hash = 0;
  for (const character of name) hash = (hash * 31 + character.codePointAt(0)) % 360;
  const tile = document.createElement('span');
  tile.className = 'station-image station-initial';
  tile.style.setProperty('--tile-hue', hash);
  tile.textContent = letter.toUpperCase();
  return tile;
}

function stationNode(station, index) {
  const isCurrent = currentStation?.id === station.id;
  const button = document.createElement('button');
  button.className = `station${isCurrent ? ' active' : ''}`;
  if (isCurrent) button.setAttribute('aria-current', 'true');
  button.dataset.index = index;
  button.type = 'button';

  const imageUrl = safeImageUrl(station.image);
  if (imageUrl) {
    const image = document.createElement('img');
    image.className = 'station-image';
    image.src = imageUrl;
    image.alt = '';
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    image.dataset.name = String(station.name || '');
    button.append(image);
  } else {
    button.append(initialTile(station.name));
  }

  const copy = document.createElement('span');
  copy.className = 'station-copy';
  const name = document.createElement('span');
  name.className = 'station-name';
  name.textContent = String(station.name || 'Unknown station');
  const metadata = document.createElement('span');
  metadata.className = 'station-meta';
  metadata.textContent = String(station.subtext || station.formats || 'Live radio');
  copy.append(name, metadata);

  const play = document.createElement('span');
  play.className = 'station-play';
  play.setAttribute('aria-hidden', 'true');
  play.textContent = '▶';
  button.append(copy, play);
  return button;
}

function renderStations(items, title = 'On the air', emptyMessage = 'No stations found. Try another search.') {
  listRequest += 1;
  showingFavorites = false;
  favoritesNav.classList.remove('active');
  favoritesNav.setAttribute('aria-pressed', 'false');
  stations = Array.isArray(items) ? items.filter(station => station?.id) : [];
  // Keep prev/next anchored to the playing station within the new list.
  currentIndex = stations.findIndex(station => station.id === currentStation?.id);
  document.querySelector('#results-title').textContent = title;
  document.querySelector('#results-count').textContent = `${stations.length} ${stations.length === 1 ? 'station' : 'stations'}`;
  if (!stations.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = emptyMessage;
    list.replaceChildren(empty);
    return;
  }

  list.replaceChildren(...stations.map(stationNode));
}

// Returns a token; a list fetch should only render if it is still current.
function setLoading() {
  const loading = document.createElement('div');
  loading.className = 'loading-state';
  loading.append(document.createElement('span'), document.createElement('span'), document.createElement('span'));
  list.replaceChildren(loading);
  document.querySelector('#results-count').textContent = '';
  showingFavorites = false;
  return ++listRequest;
}

async function getJson(url) {
  const response = await fetch(url);
  // An edge error page is HTML, not JSON, so don't surface a parser error.
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

// Resolves to null when location is unsupported, denied, or unavailable.
function requestLocation() {
  if (!navigator.geolocation) return Promise.resolve(null);
  return new Promise(resolve => {
    navigator.geolocation.getCurrentPosition(position => {
      // Only an approximate position leaves the browser. It is not persisted
      // in local storage, and the server applies the same rounding as a safeguard.
      resolve({
        latitude: Number(position.coords.latitude.toFixed(2)),
        longitude: Number(position.coords.longitude.toFixed(2)),
      });
    }, () => resolve(null), {
      enableHighAccuracy: false,
      timeout: 10_000,
      maximumAge: 300_000,
    });
  });
}

async function browse(category = 'music') {
  const request = setLoading();
  try {
    let locationQuery = '';
    if (category === 'local') {
      // Without permission the server falls back to an approximate IP location.
      const location = await requestLocation();
      if (request !== listRequest) return;
      if (location) locationQuery = `&lat=${location.latitude}&lon=${location.longitude}`;
    }
    const items = await getJson(`/api/browse?category=${encodeURIComponent(category)}${locationQuery}`);
    if (request !== listRequest) return;
    if (category === 'local') {
      renderStations(items, 'Near you', 'No nearby stations found. Try searching for your city instead.');
    } else {
      renderStations(items, `${category} radio`);
    }
  } catch (error) {
    if (request === listRequest) showError(error.message);
  }
}

// Fallback for /radio/<genre> pages rendered without stations.
async function browseGenre(genre, title) {
  const request = setLoading();
  try {
    const items = await getJson(`/api/browse?genre=${encodeURIComponent(genre)}`);
    if (request === listRequest) renderStations(items, title);
  } catch (error) {
    if (request === listRequest) showError(error.message);
  }
}

// /radio/<genre> landing pages embed their server-rendered station list.
function loadInitialStations() {
  const initial = document.querySelector('#initial-stations');
  if (!initial) return browse();
  const { genre, title } = initial.dataset;
  try {
    const items = JSON.parse(initial.textContent || 'null');
    if (Array.isArray(items) && items.length) return renderStations(items, title);
  } catch {
    // Fall through to fetching the genre.
  }
  return browseGenre(genre, title);
}

function selectStation(index, autoplay = true) {
  const station = stations[index];
  if (!station) return;
  currentIndex = index;
  return tuneStation(station, autoplay);
}

async function tuneStation(station, autoplay = true) {
  currentStation = station;
  updatePlayer();
  document.querySelectorAll('.station').forEach((node, nodeIndex) => {
    const active = nodeIndex === currentIndex;
    node.classList.toggle('active', active);
    if (active) node.setAttribute('aria-current', 'true');
    else node.removeAttribute('aria-current');
  });

  document.querySelector('#now-status').textContent = 'TUNING…';
  const request = ++tuneRequest;
  try {
    const data = await getJson(`/api/stream/${encodeURIComponent(station.id)}`);
    // A newer selection superseded this one while it was loading.
    if (request !== tuneRequest) return;
    const candidates = data.urls?.length ? data.urls : [data.url];
    streamCandidates = candidates.map(safeRemoteUrl).filter(Boolean);
    if (!streamCandidates.length) throw new Error('No playable stream was found.');
    streamCandidateIndex = 0;
    loadedRequest = request;
    loadedStationId = station.id;
    shouldBePlaying = autoplay;
    await setSource(streamCandidates[streamCandidateIndex], request);
    if (request !== tuneRequest) return;
    if (!autoplay) document.querySelector('#now-status').textContent = 'READY TO PLAY';
  } catch (error) {
    if (request !== tuneRequest) return;
    // The display already shows the new station, so don't leave the previous
    // station's stream playing (or resumable) underneath it.
    if (error.name !== 'NotAllowedError') stopAudio();
    document.querySelector('#now-status').textContent = 'OFF AIR';
    showToast(error.name === 'NotAllowedError' ? 'Press play to start listening.' : error.message);
  }
}

function stopAudio() {
  teardownHls();
  streamCandidates = [];
  streamCandidateIndex = -1;
  loadedStationId = null;
  shouldBePlaying = false;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  // load() drops the queued 'pause' event, so sync the controls directly.
  syncPlayState();
}

// Point the player at a candidate URL, routing HLS manifests through hls.js
// (or Safari's native support) and everything else straight to <audio src>.
async function setSource(url, request = tuneRequest) {
  teardownHls();
  if (isHlsUrl(url) && !audio.canPlayType('application/vnd.apple.mpegurl')) {
    return attachHls(url, request);
  }
  audio.src = url;
  return maybePlay();
}

async function maybePlay() {
  if (!shouldBePlaying) return;
  try {
    await audio.play();
  } catch (error) {
    if (error.name === 'NotAllowedError') throw error;
    // Other start failures also fire the audio 'error' event, so let the
    // shared candidate-cycling logic there handle them.
  }
}

async function attachHls(url, request = tuneRequest) {
  if (location.protocol === 'https:' && new URL(url).protocol === 'http:') {
    return handleStreamError(request);
  }
  let Hls;
  try {
    Hls = await loadHlsLibrary();
  } catch {
    Hls = null;
  }
  if (request !== tuneRequest) return;
  if (!Hls?.isSupported()) return handleStreamError(request);

  // Demuxing on a worker needs `worker-src blob:` in the CSP; running it on
  // the main thread avoids that extra policy surface for this niche path.
  hls = new Hls({ enableWorker: false });
  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (data.fatal && request === tuneRequest) handleStreamError(request);
  });
  hls.loadSource(url);
  hls.attachMedia(audio);
  return maybePlay();
}

// Retune when nothing is loaded (a failed tune) or when the loaded stream is
// a previous station whose replacement was cancelled mid-tune by a pause.
function resumePlayback() {
  if ((!audio.src && !hls) || loadedStationId !== currentStation.id) return tuneStation(currentStation);
  shouldBePlaying = true;
  // A paused live stream resumes from a stale buffer, or stalls once the
  // server drops the idle connection; reload it to rejoin the broadcast.
  setSource(streamCandidates[streamCandidateIndex], tuneRequest).catch(error => showToast(error.message));
}

// Pausing cancels a tune still in flight so it can't start playing, but keeps
// a loaded stream's request current: its error handling must survive a resume.
function pausePlayback() {
  if (loadedRequest !== tuneRequest) tuneRequest += 1;
  shouldBePlaying = false;
  audio.pause();
}

function handleStreamError(request = tuneRequest) {
  if (request !== tuneRequest) return;
  ipod.classList.remove('playing');
  teardownHls();
  if (streamCandidateIndex + 1 >= streamCandidates.length) {
    stopAudio();
    document.querySelector('#now-status').textContent = 'UNSUPPORTED STREAM';
    showToast('This station has no browser-compatible stream. Try another station.');
    return;
  }
  streamCandidateIndex += 1;
  document.querySelector('#now-status').textContent = 'TRYING ANOTHER SIGNAL…';
  setSource(streamCandidates[streamCandidateIndex], request).catch(() => {});
}

artworkImage.addEventListener('load', () => {
  if (artworkImage.getAttribute('src')) artwork.classList.add('has-image');
});
artworkImage.addEventListener('error', () => {
  artwork.classList.remove('has-image');
  artworkImage.removeAttribute('src');
});

function updateMediaSession(imageUrl) {
  if (!('mediaSession' in navigator) || !currentStation) return;
  if (typeof MediaMetadata === 'function') {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: String(currentStation.name || 'Radio Roam'),
      artist: String(currentStation.subtext || currentStation.formats || 'Live radio'),
      album: 'Radio Roam',
      artwork: imageUrl ? [{ src: imageUrl }] : [],
    });
  }
}

function updatePlayer() {
  if (!currentStation) return;
  document.querySelector('#now-name').textContent = currentStation.name;
  document.querySelector('#now-subtext').textContent = currentStation.subtext || currentStation.formats || 'Live radio';
  const imageUrl = safeImageUrl(currentStation.image);
  artwork.classList.remove('has-image');
  if (imageUrl) {
    artworkImage.src = imageUrl;
    if (artworkImage.complete && artworkImage.naturalWidth > 0) artwork.classList.add('has-image');
  } else {
    artworkImage.removeAttribute('src');
  }
  const favorited = isFavorite(currentStation.id);
  favoriteButton.classList.toggle('active', favorited);
  favoriteButton.setAttribute('aria-pressed', String(favorited));
  favoriteButton.setAttribute('aria-label', favorited ? 'Remove from favorites' : 'Favorite current station');
  favoriteButton.textContent = favorited ? '♥' : '♡';
  updateMediaSession(imageUrl);
}

function isFavorite(id) { return favorites.some(station => station.id === id); }

function toggleFavorite() {
  if (!currentStation) return showToast('Choose a station first.');
  if (isFavorite(currentStation.id)) {
    favorites = favorites.filter(station => station.id !== currentStation.id);
    showToast('Removed from favorites');
  } else {
    favorites.push(currentStation);
    showToast('Saved to favorites');
  }
  try {
    localStorage.setItem(favoritesKey, JSON.stringify(favorites));
  } catch {
    showToast('Favorites could not be saved in this browser.');
  }
  updatePlayer();
  if (showingFavorites) showFavorites();
}

function showFavorites() {
  document.querySelectorAll('.category').forEach(button => {
    button.classList.remove('active');
    button.setAttribute('aria-pressed', 'false');
  });
  renderStations(favorites, 'Your favorites', 'No favorites yet. Tap the heart on a station to save it.');
  showingFavorites = true;
  favoritesNav.classList.add('active');
  favoritesNav.setAttribute('aria-pressed', 'true');
}

function showToast(message) {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2600);
}

function showError(message) {
  const empty = document.createElement('div');
  empty.className = 'empty';
  empty.textContent = message;
  list.replaceChildren(empty);
  showToast(message);
}

function step(direction) {
  if (!stations.length) return;
  const nextIndex = currentIndex < 0 ? 0 : (currentIndex + direction + stations.length) % stations.length;
  selectStation(nextIndex);
}

document.querySelector('#search-form').addEventListener('submit', async event => {
  event.preventDefault();
  const query = document.querySelector('#search-input').value.trim();
  if (!query) return;
  document.querySelectorAll('.category').forEach(button => {
    button.classList.remove('active');
    button.setAttribute('aria-pressed', 'false');
  });
  const request = setLoading();
  try {
    const items = await getJson(`/api/search?q=${encodeURIComponent(query)}`);
    if (request === listRequest) renderStations(items, `Results for “${query}”`);
  } catch (error) {
    if (request === listRequest) showError(error.message);
  }
});

document.querySelector('.categories').addEventListener('click', event => {
  const button = event.target.closest('.category');
  if (!button) return;
  document.querySelectorAll('.category').forEach(item => {
    const active = item === button;
    item.classList.toggle('active', active);
    item.setAttribute('aria-pressed', String(active));
  });
  browse(button.dataset.category);
});

list.addEventListener('click', event => {
  const station = event.target.closest('.station');
  if (station) selectStation(Number(station.dataset.index));
});

// Plenty of the published favicon URLs are dead. Listen during capture, since
// image errors don't bubble, and swap the broken image for a letter tile.
list.addEventListener('error', event => {
  const image = event.target;
  if (image.tagName !== 'IMG' || !image.classList.contains('station-image')) return;
  image.replaceWith(initialTile(image.dataset.name || ''));
}, true);

playButton.addEventListener('click', () => {
  if (!currentStation) {
    if (!stations.length) return showToast('Choose a station first.');
    return selectStation(0);
  }
  if (audio.paused) resumePlayback();
  else pausePlayback();
});
document.querySelector('#previous').addEventListener('click', () => step(-1));
document.querySelector('#next').addEventListener('click', () => step(1));
favoriteButton.addEventListener('click', toggleFavorite);
favoritesNav.addEventListener('click', showFavorites);

document.querySelector('.menu-button').addEventListener('click', () => {
  document.querySelector('#search-input').focus();
  const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  window.scrollTo({ top: 0, behavior });
});

// The wheel's lower button opens the volume bar; muting lives inside it, so
// adjusting the volume no longer requires muting first. Both labels follow
// the element's real state, whichever control changed it.
const volumeToggle = document.querySelector('#volume-toggle');
const volumeBar = document.querySelector('#volume-bar');
const muteButton = document.querySelector('#mute');
function setVolumeBarOpen(open) {
  volumeBar.classList.toggle('visible', open);
  volumeBar.inert = !open;
  volumeToggle.setAttribute('aria-expanded', String(open));
}
volumeToggle.addEventListener('click', () => {
  setVolumeBarOpen(!volumeBar.classList.contains('visible'));
});
document.addEventListener('click', event => {
  if (!volumeBar.classList.contains('visible')) return;
  if (volumeBar.contains(event.target) || volumeToggle.contains(event.target)) return;
  setVolumeBarOpen(false);
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !volumeBar.classList.contains('visible')) return;
  const hadFocus = volumeBar.contains(document.activeElement);
  setVolumeBarOpen(false);
  if (hadFocus) volumeToggle.focus();
});
muteButton.addEventListener('click', () => { audio.muted = !audio.muted; });
volume.addEventListener('input', () => { audio.volume = Number(volume.value); audio.muted = false; });
function updateVolumeControls() {
  const silent = audio.muted || audio.volume === 0;
  volumeToggle.textContent = silent ? 'MUTE' : 'VOL';
  muteButton.textContent = audio.muted ? '×' : '−';
  muteButton.setAttribute('aria-pressed', String(audio.muted));
  muteButton.setAttribute('aria-label', audio.muted ? 'Unmute' : 'Mute');
}
audio.addEventListener('volumechange', updateVolumeControls);
audio.volume = Number(volume.value);
updateVolumeControls();
function syncPlayState() {
  ipod.classList.toggle('playing', !audio.paused);
  playButton.setAttribute('aria-label', audio.paused ? 'Play' : 'Pause');
  if ('mediaSession' in navigator) {
    navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
  }
}

if ('mediaSession' in navigator) {
  const handlers = {
    play: () => {
      if (!currentStation) {
        if (stations.length) selectStation(0);
        return;
      }
      resumePlayback();
    },
    pause: pausePlayback,
    previoustrack: () => step(-1),
    nexttrack: () => step(1),
  };
  for (const [action, handler] of Object.entries(handlers)) {
    try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* unsupported action */ }
  }
}
audio.addEventListener('play', syncPlayState);
audio.addEventListener('playing', () => {
  syncPlayState();
  if (currentStation) document.querySelector('#now-status').textContent = 'NOW BROADCASTING';
});
audio.addEventListener('waiting', () => {
  if (currentStation && shouldBePlaying) document.querySelector('#now-status').textContent = 'TUNING…';
});
audio.addEventListener('pause', () => {
  syncPlayState();
  if (currentStation && !shouldBePlaying && (audio.src || hls)) {
    document.querySelector('#now-status').textContent = 'PAUSED';
  }
});
audio.addEventListener('error', () => {
  // While hls.js is attached, MSE failures also bubble to this event; its
  // own Hls.Events.ERROR handler already drives cycling, so skip here to
  // avoid double-advancing streamCandidateIndex for the same failure.
  if (!audio.src || hls) return;
  handleStreamError(tuneRequest);
});

function updateClock() {
  document.querySelector('#clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
updateClock();
setInterval(updateClock, 30000);
loadInitialStations();
