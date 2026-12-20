// Genre landing pages at /radio/<slug>. `id` is the TuneIn genre guide ID;
// `name` reads naturally before "radio" in titles and headings.
export const GENRES = [
  { slug: 'pop', id: 'g61', group: 'Music', name: 'Pop', description: 'Stream Top 40 and pop radio live: chart hits, new releases and pop classics from stations around the world.' },
  { slug: 'rock', id: 'g19', group: 'Music', name: 'Rock', description: 'Listen to live rock radio, from modern rock and alternative to hard-hitting guitar stations worldwide.' },
  { slug: 'classic-rock', id: 'g54', group: 'Music', name: 'Classic Rock', description: 'Tune in to classic rock radio playing the legends of the 60s, 70s and 80s, live and free.' },
  { slug: 'jazz', id: 'g11', group: 'Music', name: 'Jazz', description: 'Listen to jazz radio online: swing, bebop, modern and vocal jazz from stations around the globe.' },
  { slug: 'smooth-jazz', id: 'g71', group: 'Music', name: 'Smooth Jazz', description: 'Relax with smooth jazz radio streaming laid-back saxophone, guitar and quiet-storm grooves.' },
  { slug: 'classical', id: 'g5', group: 'Music', name: 'Classical', description: 'Stream classical music radio live: symphonies, opera, chamber music and piano from broadcasters worldwide.' },
  { slug: 'country', id: 'g26', group: 'Music', name: 'Country', description: 'Listen to country radio live, with today’s country hits, classic country and Americana.' },
  { slug: 'hip-hop', id: 'g128', group: 'Music', name: 'Hip Hop', description: 'Stream hip hop and rap radio live, from current hits to old-school classics.' },
  { slug: 'rnb', id: 'g4152', group: 'Music', name: 'R&B', description: 'Listen to R&B radio online: contemporary R&B, slow jams and throwback favorites.' },
  { slug: 'soul', id: 'g18', group: 'Music', name: 'Soul', description: 'Tune in to soul radio streaming Motown, funk and classic soul from stations worldwide.' },
  { slug: 'electronic', id: 'g59', group: 'Music', name: 'Dance & Electronic', description: 'Stream dance and electronic radio live: EDM, trance, drum and bass and club anthems.' },
  { slug: 'house', id: 'g2757', group: 'Music', name: 'House', description: 'Listen to house music radio live, from deep house to tech house and classic club tracks.' },
  { slug: 'techno', id: 'g2758', group: 'Music', name: 'Techno', description: 'Stream techno radio online with non-stop electronic sets from stations around the world.' },
  { slug: 'ambient', id: 'g2804', group: 'Music', name: 'Ambient', description: 'Unwind with ambient radio: atmospheric, downtempo and drone music streaming live.' },
  { slug: 'chill', id: 'g2759', group: 'Music', name: 'Chill', description: 'Listen to chill radio for lo-fi, chillout and easy downtempo music, live and free.' },
  { slug: 'indie', id: 'g2748', group: 'Music', name: 'Indie', description: 'Discover indie radio streaming independent rock, pop and new music from around the world.' },
  { slug: 'metal', id: 'g373', group: 'Music', name: 'Metal', description: 'Stream metal radio live: heavy metal, thrash, death metal and metalcore stations.' },
  { slug: 'blues', id: 'g106', group: 'Music', name: 'Blues', description: 'Listen to blues radio online, from Delta and Chicago blues to modern blues rock.' },
  { slug: 'reggae', id: 'g85', group: 'Music', name: 'Reggae', description: 'Tune in to reggae radio streaming roots, dub and dancehall live.' },
  { slug: 'latin', id: 'g4153', group: 'Music', name: 'Latin', description: 'Stream Latin music radio live: reggaeton, salsa, bachata, regional Mexican and Latin pop.' },
  { slug: 'k-pop', id: 'g2789', group: 'Music', name: 'K-Pop', description: 'Listen to K-pop radio online with the latest Korean pop hits and idol favorites.' },
  { slug: 'bollywood', id: 'g2762', group: 'Music', name: 'Bollywood', description: 'Stream Bollywood radio live with Hindi film songs, classics and new releases.' },
  { slug: 'world', id: 'g22', group: 'Music', name: 'World Music', description: 'Explore world music radio featuring sounds and traditions from every continent.' },
  { slug: 'folk', id: 'g79', group: 'Music', name: 'Folk', description: 'Listen to folk radio streaming acoustic, traditional and singer-songwriter music.' },
  { slug: 'oldies', id: 'g16', group: 'Music', name: 'Oldies', description: 'Tune in to oldies radio playing hits from the 50s, 60s and 70s, live and free.' },
  { slug: '80s', id: 'g42', group: 'Music', name: '80s', description: 'Stream 80s radio live: synth-pop, new wave, rock and the biggest hits of the decade.' },
  { slug: '90s', id: 'g2677', group: 'Music', name: '90s', description: 'Listen to 90s radio online with grunge, Eurodance, R&B and pop hits of the decade.' },
  { slug: 'christian', id: 'g99', group: 'Music', name: 'Christian', description: 'Stream Christian radio live with contemporary Christian music and worship.' },
  { slug: 'gospel', id: 'g103', group: 'Music', name: 'Gospel', description: 'Listen to gospel radio online with traditional and contemporary gospel music.' },
  { slug: 'news', id: 'g255', group: 'Talk', name: 'News', description: 'Listen to live news radio from around the world: breaking news, headlines and analysis.' },
  { slug: 'talk', id: 'g2', group: 'Talk', name: 'Talk', description: 'Stream talk radio live with interviews, call-in shows and debate from stations worldwide.' },
  { slug: 'public-radio', id: 'g266', group: 'Talk', name: 'Public', description: 'Tune in to public radio stations streaming news, culture and music programming live.' },
  { slug: 'sports-talk', id: 'g2723', group: 'Talk', name: 'Sports Talk', description: 'Listen to sports talk radio live with game coverage, analysis and fan call-ins.' },
  { slug: 'comedy', id: 'g209', group: 'Talk', name: 'Comedy', description: 'Stream comedy radio online with stand-up, sketches and funny talk, live and free.' },
];

export const GENRES_BY_SLUG = new Map(GENRES.map(genre => [genre.slug, genre]));

// Headings for each `group`, in display order.
const GROUP_HEADINGS = [['Music', 'Music'], ['Talk', 'News & talk']];

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
}

// The "Browse by genre" link lists, marking the current page's genre.
export function genreLinksHtml(currentSlug = null) {
  return GROUP_HEADINGS.map(([group, heading]) => {
    const links = GENRES.filter(genre => genre.group === group).map(genre => {
      const current = genre.slug === currentSlug ? ' aria-current="page"' : '';
      return `<li><a class="genre-link" href="/radio/${genre.slug}"${current}>${escapeHtml(genre.name)} radio</a></li>`;
    });
    return `<div><h3>${escapeHtml(heading)}</h3><ul aria-label="${escapeHtml(heading)} genres">${links.join('')}</ul></div>`;
  }).join('');
}

// Fills the empty `[data-genre-links]` container in index.html.
export function withGenreLinks(rewriter, currentSlug = null) {
  return rewriter.on('[data-genre-links]', {
    element: element => element.setInnerContent(genreLinksHtml(currentSlug), { html: true }),
  });
}

// Headers for HTML rewritten from a static asset: the asset's ETag and
// length no longer describe the body.
export function rewrittenHeaders(source) {
  const headers = new Headers(source.headers);
  headers.delete('etag');
  headers.delete('content-length');
  headers.set('content-type', 'text/html; charset=utf-8');
  return headers;
}
