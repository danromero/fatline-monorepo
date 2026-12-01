import { webOn } from "./env.ts";
import type { Context, Env } from "./env.ts";
import { hashOfScript, notFound } from "./http.ts";
import { PUBLIC_IPHONE_DOWNLOAD } from "./invitelink.ts";
import { OPEN_SCRIPT } from "./links.ts";

/**
 * The web app (docs/NETWORK.md, Browsers): a network with WEB=on serves it from its own address, so the
 * app's requests are same-origin and its key works only here. The files are built from network/web
 * into web/dist and reach the Worker as static assets (wrangler.jsonc). A server without them, or
 * without WEB=on, answers as it always did.
 */

/** Whether this server has the web app to serve. */
export const webReady = (env: Env) => webOn(env) && env.ASSETS !== undefined;

/** A phone or a tablet, which gets the page that points to the iPhone app instead: the web app is for computers. */
export const onPhone = (request: Request) => /Mobi|iPhone|iPad|iPod|Android/i.test(request.headers.get("user-agent") ?? "");

/**
 * The app loads only its own files and talks only to this network: no inline script or style, nothing
 * from another origin, and no page may frame it. `blob:` is for pictures picked to post, before they upload.
 */
export const WEB_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' blob:", "font-src 'self'", "connect-src 'self'",
  "worker-src 'self'", "manifest-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join("; ");

async function asset(env: Env, request: Request, path: string, headers: Record<string, string>): Promise<Response | null> {
  const response = await env.ASSETS!.fetch(new Request(new URL(path, request.url), { method: request.method === "HEAD" ? "HEAD" : "GET" }));
  if (response.status !== 200) return null;
  const answer = new Response(response.body, response);
  for (const [name, value] of Object.entries({ "x-content-type-options": "nosniff", ...headers })) answer.headers.set(name, value);
  return answer;
}

/**
 * One of the app's pages. Every one is the same document, which reads the address itself. Null when
 * this server has no app, or on a phone, unless `phones`: a welcome-back link, which a phone without
 * Fatline may go on with here (links.ts, backPage).
 */
export function webPage(context: Context, request: Request, phones = false): Promise<Response | null> | null {
  if (!webReady(context.env) || (!phones && onPhone(request))) return null;
  return asset(context.env, request, "/index.html", {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": WEB_CSP,
    // Always asked for again, so a new build shows on the next visit; the service worker shows the kept one meanwhile.
    "cache-control": "no-cache",
    "referrer-policy": "no-referrer",
    "cross-origin-opener-policy": "same-origin",
  });
}

/** The app's own files, named by their contents, so they never change. */
export function webFile(context: Context, request: Request, path: string): Promise<Response | null> | null {
  if (!webReady(context.env)) return null;
  return asset(context.env, request, path, { "cache-control": "public, max-age=31536000, immutable" });
}

/** The service worker, at the root so it can answer for the app's pages. Asked for again each time, as browsers do anyway. */
export function webWorker(context: Context, request: Request): Promise<Response | null> | null {
  if (!webReady(context.env)) return null;
  return asset(context.env, request, "/sw.js", { "cache-control": "no-cache", "content-security-policy": "default-src 'none'; connect-src 'self'" });
}

/**
 * What a phone gets at the app's address: the network is in Fatline for iPhone, and on the web from a
 * computer. Null when this server has no app, so the address answers as it always did. Reads nothing.
 */
export async function phonePage(context: Context, request: Request): Promise<Response | null> {
  if (!webReady(context.env) || !onPhone(request)) return null;
  const open = `fatline://open?network=${encodeURIComponent(context.host)}`;
  const download = context.env.IPHONE_DOWNLOAD_URL?.trim() || PUBLIC_IPHONE_DOWNLOAD;
  const get = /^https:\/\/[^\s"<>]+$/.test(download) ? download : PUBLIC_IPHONE_DOWNLOAD;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Fatline</title>
<style>
:root { color-scheme: light dark; --paper: #fdfbf7; --ink: #0a2f1d; --outline: #c5cec6; }
@media (prefers-color-scheme: dark) { :root { --paper: #121b16; --ink: #f0f1e9; --outline: #506256; } }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--paper); color: var(--ink);
  font: 16px/22px Inter, -apple-system, system-ui, sans-serif; }
main { padding: 32px; max-width: 326px; display: flex; flex-direction: column; gap: 8px; }
p { margin: 0 0 16px; }
a { height: 44px; border-radius: 22px; line-height: 44px; text-align: center; text-decoration: none; font-weight: 600; color: var(--ink);
  box-shadow: inset 0 0 0 1px var(--outline); }
a#open { background: var(--ink); color: var(--paper); box-shadow: none; }
</style></head>
<body><main><p>On a phone, this private network is in Fatline for iPhone. On a computer, open this address in a browser.</p>
<a id="open" href="${open}">Open in Fatline</a><a href="${get.replace(/&/g, "&amp;")}">Get Fatline for iPhone</a></main>
<script>${OPEN_SCRIPT}</script>
</body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${await hashOfScript(OPEN_SCRIPT)}'; frame-ancestors 'none'`,
      "x-content-type-options": "nosniff",
    },
  });
}
