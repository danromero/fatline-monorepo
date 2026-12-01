import { networkHost, networkOrigin } from "../protocol/approvals.ts";
import { formerHosts } from "./env.ts";
import type { Env } from "./env.ts";
import { errorResponse, HttpError, refused } from "./http.ts";

/**
 * A worker that removes itself: the old address's copy of the web app keeps its own document, so a
 * browser that had it would never ask the network for a page again. The browser checks `/sw.js` on a
 * visit, finds this one, and the next page it loads is the redirect below.
 */
const RETIRING_WORKER = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil((async () => {
  for (const key of await caches.keys()) await caches.delete(key);
  await self.registration.unregister();
  for (const client of await self.clients.matchAll({ type: "window" })) client.navigate(client.url);
})()));
`;

/** Whether a request's address is `former`, whatever its case, with or without a dot at its end, and on any port when `former` names none. */
function isAt(url: URL, former: string): boolean {
  const name = url.hostname.toLowerCase().replace(/\.$/, "");
  return former === url.host.toLowerCase() || former === name;
}

/**
 * What a request to one of FORMER_HOSTS gets, or null for a request to anywhere else. A network's
 * address is in every signature (docs/NETWORK.md), and the apps know a network by it, so nothing is
 * answered at an old address as the network: an app there adds the network again at NETWORK_HOST.
 * Nothing here reads the database.
 *
 * - A page (`GET` or `HEAD` outside the API) goes to the same path on NETWORK_HOST, for good.
 * - `/sw.js` answers the worker above. Apple's association file is a 404, so an app whose Associated
 *   Domains name this one host stops opening its links itself. (An app that names every host of a
 *   domain, as `*.example.com`, reads the domain's own file and keeps opening them.)
 * - The API tells an app the network isn't here, in the words apps before this already act on. A
 *   signed-in app's request is a 401, so it signs in again; signing in is a 403 as `refused`, which an
 *   app shows as a network it's no longer in and can remove. Anything else is a 410. Each says where
 *   the network went, with `code: "moved"` and the new `host`.
 */
export function movedAnswer(env: Env, request: Request): Response | null {
  const url = new URL(request.url);
  const former = formerHosts(env);
  if (!former.length) return null;
  const host = networkHost(env.NETWORK_HOST ?? "")!;
  // The network's own address is never a former one, even when it's an old name on another port.
  if (url.host.toLowerCase() === host || !former.some((one) => isAt(url, one))) return null;
  const reads = request.method === "GET" || request.method === "HEAD";
  const api = /^\/api(\/|$)/.test(url.pathname);
  if (reads && url.pathname === "/sw.js") {
    return new Response(request.method === "HEAD" ? null : RETIRING_WORKER, {
      headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" },
    });
  }
  if (reads && url.pathname === "/.well-known/apple-app-site-association") return errorResponse(new HttpError(404, "Not found."));
  if (reads && !api) {
    return new Response(null, { status: 308, headers: { location: `${networkOrigin(host)}${url.pathname}${url.search}`, "cache-control": "no-store" } });
  }
  const message = `This network moved to ${host}. Add it there in Fatline.`;
  if (api && request.method === "POST" && /^\/api\/v1\/session\/?$/.test(url.pathname)) {
    const gone = refused(message);
    return errorResponse(new HttpError(gone.status, message, "moved", { ...gone.extra, host }));
  }
  const status = api && request.headers.has("authorization") ? 401 : 410;
  return errorResponse(new HttpError(status, message, "moved", { host }));
}
