import { INVITE_CODE } from "../protocol/approvals.ts";
import { hashOfScript, json } from "./http.ts";

/**
 * Links to posts, `https://<host>/p/<hash>`. Outside the apps they show a page that opens the post in
 * Fatline. With APPLE_APP_ID set, the network also serves Apple's association file, so an app whose
 * Associated Domains name this host opens those links itself, without the page.
 */

/**
 * Tries the page's own link once as the page loads, so a browser that knows `fatline://` offers to open
 * the app at once. The button stays for the rest. It reads the link from the page, so its text is the
 * same on every page, and the one hash in the CSP allows it.
 */
export const OPEN_SCRIPT = `location.href = document.getElementById("open").href;`;

/** The page a post's link shows outside the apps. It shows nothing from the post. `hash` is checked by the route. */
export function openPage(host: string, hash: string) {
  return appPage(`fatline://open?network=${encodeURIComponent(host)}&amp;post=${hash}`, "This post is in a private Fatline network.");
}

/**
 * A welcome-back link's page, `https://<host>/b#<code>` (welcomeback.ts). The code rides after the #,
 * so this page is the same for every link and the server never sees one. Its script says when the link
 * is incomplete. Otherwise, on an iPhone or iPad (an iPad's Safari says it's a Mac, with a touch screen)
 * it hands the code to the app, and offers the web app too, where the network has one: Fatline for
 * iPhone may not be there. Anywhere else, on such a network, it sends the code on to the web app,
 * still after the #, and leaves nothing of it in the history; with no web app, to the app as before.
 */
export const BACK_SCRIPT = `const code = location.hash.slice(1), open = document.getElementById("open"), web = document.getElementById("web");
const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
if (!/^[A-Za-z0-9_-]{43}$/.test(code)) { open.remove(); if (web) web.remove(); document.getElementById("line").textContent = "This link isn't complete. Ask whoever sent it for a new one."; }
else if (web && !apple) location.replace(web.getAttribute("href") + "#" + code);
else { if (web) web.href += "#" + code; open.href += "&back=" + code; location.href = open.href; }`;

/** Where the web app takes a welcome-back link's code, after the #. Served on a phone too (index.ts). */
export const WEB_BACK_PATH = "/welcome-back";

/** The page a welcome-back link shows outside the apps. `web`: this network serves the web app. Reads nothing. */
export function backPage(host: string, web: boolean) {
  return appPage(`fatline://open?network=${encodeURIComponent(host)}`, "This link signs you back in to a private Fatline network.", BACK_SCRIPT,
    web ? `<a id="web" class="quiet" href="${WEB_BACK_PATH}">Continue on the Web</a>` : "");
}

/** A browser key's name in a `/w/` link: one line, at most 64 characters. */
const BROWSER_NAME = /^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]{1,64}$/u;

/**
 * The page a browser's sign-in link, `https://<host>/w/<network key>`, shows where no app opened it:
 * a phone without Fatline, or a computer. A browser shows the link as a code for a member's iPhone to
 * scan, and the app that opens it asks before approving the key (docs/NETWORK.md, Browsers). The link
 * may carry `name`, what the browser calls itself, `t`, when it was made, and `invite`, for someone
 * joining; each is passed on only when shaped as one. `key` is checked by the route. Reads nothing.
 */
export function browserPage(host: string, key: string, query: URLSearchParams) {
  const name = query.get("name")?.trim() ?? "";
  const invite = query.get("invite") ?? "";
  // When the browser made the link, in Unix seconds: the app refuses one that's gone stale.
  const made = query.get("t") ?? "";
  const extra = (BROWSER_NAME.test(name) ? `&amp;name=${encodeURIComponent(name)}` : "") + (/^\d{9,11}$/.test(made) ? `&amp;t=${made}` : "") +
    (INVITE_CODE.test(invite) ? `&amp;invite=${encodeURIComponent(invite)}` : "");
  return appPage(`fatline://open?network=${encodeURIComponent(host)}&amp;web=${key}${extra}`, "Sign this browser in with Fatline on your iPhone.");
}

/**
 * A page with one line and one button, which opens a `fatline://` link, and maybe a quieter second link
 * under it (`more`). All are the server's own words.
 */
async function appPage(link: string, line: string, script = OPEN_SCRIPT, more = "") {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Fatline</title>
<style>
:root { color-scheme: light dark; --paper: #f6f1e6; --ink: #1f3d2b; }
@media (prefers-color-scheme: dark) { :root { --paper: #14211a; --ink: #efe8d8; } }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--paper); color: var(--ink);
  font: 16px/1.4 Inter, -apple-system, system-ui, sans-serif; }
main { text-align: center; padding: 16px; }
a { display: inline-block; margin-top: 16px; padding: 0 24px; line-height: 44px; border-radius: 999px; background: var(--ink); color: var(--paper);
  text-decoration: none; font-weight: 600; }
a.quiet { display: block; width: fit-content; margin: 8px auto 0; background: none; color: var(--ink); }
</style></head>
<body><main><p id="line">${line}</p><a id="open" href="${link}">Open in Fatline</a>${more}</main>
<script>${script}</script>
</body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${await hashOfScript(script)}'; frame-ancestors 'none'`,
      // A welcome-back code is in this page's address: it's sent on to nobody.
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}

/** An App ID: a 10-character team ID, then the bundle ID, such as `ABCDE12345.com.example.fatline`. */
const APP_ID = /^[A-Z0-9]{10}\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*$/;

/** The App IDs in APPLE_APP_ID, separated by commas. One that isn't shaped like an App ID is left out. */
export function appleAppIDs(setting: string | undefined): string[] {
  const listed = (setting ?? "").split(",").map((id) => id.trim()).filter((id) => APP_ID.test(id));
  return [...new Set(listed)];
}

/**
 * GET /.well-known/apple-app-site-association, in Apple's current format: every listed app may open
 * `/p/*` and `/i/*`, posts and invites, and with WEB=on `/w/*`, a browser's sign-in link. Apple's CDN fetches it over HTTPS with no cookies, so it reads nothing and needs no session.
 * Null, so the request ends in a 404, when APPLE_APP_ID lists no App ID.
 */
export function appSiteAssociation(env: { APPLE_APP_ID?: string; WEB?: string }): Response | null {
  const appIDs = appleAppIDs(env.APPLE_APP_ID);
  if (!appIDs.length) return null;
  const components = [{ "/": "/p/*", comment: "A post's link." }, { "/": "/i/*", comment: "An invite's link." }];
  // Only a network that lets browsers sign in has these links. As env.ts's webOn reads it; this file
  // stays free of the Worker's types, so tests can import it.
  if (env.WEB === "on") components.push({ "/": "/w/*", comment: "A browser's sign-in link." });
  const file = { applinks: { details: [{ appIDs, components }] } };
  return json(file, 200, { "cache-control": "public, max-age=3600" });
}

/**
 * The post a link names when it's one of this network's own post links, `https://<host>/p/<hash>`
 * with nothing more in the path, as the apps' PostLink reads one; otherwise null. The hash comes back
 * lowercase. A post that links another here shows it as a quote (docs/NETWORK.md, Links to posts).
 * `hosts` are lowercase: the network's own, and any it had before it moved (FORMER_HOSTS).
 */
export function ownPostHash(url: string, hosts: readonly string[]): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || !hosts.includes(parsed.host.toLowerCase())) return null;
  const match = /^\/p\/(0x[0-9a-fA-F]{40})$/.exec(parsed.pathname);
  return match ? match[1]!.toLowerCase() : null;
}
