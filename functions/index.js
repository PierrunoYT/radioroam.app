// The homepage is index.html with the "Browse by genre" links generated from
// functions/_lib/genres.js, so they always match the /radio/<genre> pages.
import { rewrittenHeaders, withGenreLinks } from './_lib/genres.js';

export async function onRequestGet({ request, env }) {
  const shell = await env.ASSETS.fetch(new URL('/', request.url));
  if (!shell.ok) return shell;
  const page = withGenreLinks(new HTMLRewriter()).transform(shell);
  return new Response(page.body, { status: 200, headers: rewrittenHeaders(page) });
}

export const onRequestHead = onRequestGet;
