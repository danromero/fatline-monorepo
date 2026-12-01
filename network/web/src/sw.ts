// The service worker. It keeps the app's own document and files, so a later visit starts with no
// network at all, and each picture by its ID, since a picture's signed link changes every hour.
// Everything else (the API, the admin pages, invites) goes straight to the network, untouched.

interface FetchEventLike extends Event {
  request: Request;
  respondWith(response: Promise<Response>): void;
  waitUntil(work: Promise<unknown>): void;
}
const worker = self as unknown as {
  addEventListener(type: string, listener: (event: FetchEventLike) => void): void;
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
};

const SHELL = "fatline-shell-1";
const PICTURES = "fatline-pictures-1";
/** The app's pages, which are all one document (the server's WEB_PAGE, a post's and an invite's links, and where a welcome-back link's code goes). */
const PAGE = /^\/(?:|activity(?:\/p\/0x[0-9a-fA-F]{40}|\/updates)?|members(?:\/\d{1,16})?|settings(?:\/(?:browsers|passkeys|profile|leave|updates))?|p\/0x[0-9a-fA-F]{40}|i\/[A-Za-z0-9\-._~]{1,128}|welcome-back)$/;

/** This build's files, filled in as it's built (vite.config.ts): the script, the styles, and the code loaded on first use. */
const FILES: string[] = ["__FATLINE_APP_FILES__"];

/**
 * Fetches the document and every file this build has, and keeps them, replacing an older build's.
 * Run once, as this worker installs: a new build is a new worker, so the document and its files are
 * always from the same one.
 */
async function keepShell() {
  const response = await fetch("/", { cache: "no-cache" });
  if (!response.ok || !(response.headers.get("content-type") ?? "").includes("text/html")) throw new Error("No app to keep");
  const cache = await caches.open(SHELL);
  const files = FILES;
  await Promise.all(files.map(async (file) => (await cache.match(file)) ?? cache.add(file)));
  await cache.put("/", response);
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    if (path !== "/" && !files.includes(path)) await cache.delete(request);
  }
}

worker.addEventListener("install", (event) => event.waitUntil(keepShell().then(() => worker.skipWaiting())));
worker.addEventListener("activate", (event) => event.waitUntil(worker.clients.claim()));

worker.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;
  if (request.mode === "navigate" && PAGE.test(url.pathname)) {
    // The kept document at once. A newer build arrives as a newer worker, which the browser checks for on each visit.
    event.respondWith((async () => (await (await caches.open(SHELL)).match("/")) ?? fetch(request))());
  } else if (url.pathname.startsWith("/app/")) {
    event.respondWith((async () => (await (await caches.open(SHELL)).match(url.pathname)) ?? fetch(request))());
  } else if (/^\/media\/[^/]+\/(display|thumb|original)$/.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(PICTURES);
      const kept = await cache.match(url.pathname);
      if (kept) return kept;
      const response = await fetch(request);
      if (response.ok) await cache.put(url.pathname, response.clone());
      return response;
    })());
  }
});
