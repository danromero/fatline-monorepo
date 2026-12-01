import { networkOrigin } from "../protocol/approvals.ts";
import { joinMentions } from "../protocol/text.ts";
import * as admin from "./admin.ts";
import { dailyReadsOn, roleOf, storiesOn, webOn } from "./env.ts";
import { DAILY, FREE_READ, READS_KEPT_DAYS, readUsage } from "./daily.ts";
import { makeLink } from "./welcomeback.ts";
import type { Context, Viewer } from "./env.ts";
import { base64url, decodePart, escape, hashOfScript, HttpError, json, problemMessage, readBytes, sha256Hex, TEXT, textField } from "./http.ts";
import { deleteFeedback, deleteFeedbackList, replyToFeedback, setFeedbackNote, setFeedbackStatus, setFeedbackTag } from "./feedback.ts";
import { deleteErrors, errorDetail, recentErrors } from "./errors.ts";
import type { FeedbackStatus, SavedPost } from "./feedback.ts";
import { at, day, ERRORS_SHOWN, errorsMarkdown, feedbackMarkdown, handle, partsOf, readFeedback, showOf, SHOWS, STATUS_NAMES } from "./queue.ts";
import type { FeedbackRow, Show } from "./queue.ts";
import { iconPath, MAX_ICON_BYTES, removeIcon, saveIcon } from "./icon.ts";
import { mediaLinks } from "./media.ts";
import { settings, usernames } from "./store.ts";
import { webReady } from "./web.ts";

/** Settings' note on a network deployed without a bucket, where nothing can upload a picture. */
const PICTURES_OFF = `<p class="meta">Pictures are off: this network was deployed without an R2 bucket, so nobody can post one, and members show their initials. To turn them on, add R2 to the Cloudflare account (<a href="https://dash.cloudflare.com/?to=/:account/r2/overview">R2 in the dashboard</a>), then deploy again.</p>`;

/**
 * The admin pages at /admin. Fatline's Manage Network asks for a one-time link, which signs the
 * browser in with a cookie only HTTPS can read. Every form carries a token tied to that sign-in, and
 * the cookie isn't sent from other sites.
 */

const LINK_LIFETIME = 60;
/** The network key `?5`, of FID `?2`, and its device, still live. */
const LIVE_KEY = `SELECT 1 FROM network_keys n JOIN device_keys d ON d.key = n.device_key
  WHERE n.key = ?5 AND n.fid = ?2 AND n.revoked IS NULL AND d.revoked IS NULL`;
const SESSION_LIFETIME = 12 * 60 * 60;
const COOKIE = "fatline_admin";
/**
 * The token forms carry when a console serves these pages (console.ts). The console checks each form's
 * origin itself, and only a Worker on this account can reach it, so the pages skip their own checks.
 */
const CONSOLE_CSRF = "console";

/** POST /api/v1/admin-link. */
export async function adminLink(context: Context, viewer: Viewer) {
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  await context.db
    .prepare("INSERT INTO admin_links (token, fid, expires, network_key) VALUES (?, ?, ?, ?)")
    .bind(await sha256Hex(token), viewer.fid, context.now + LINK_LIFETIME, viewer.networkKey)
    .run();
  return json({ url: `${networkOrigin(context.host)}/admin/login?token=${token}` });
}


function ago(now: number, time: number) {
  const seconds = Math.max(0, now - time);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  const days = Math.floor(seconds / 86400);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

const when = (now: number, time: number) => `<time datetime="${new Date(time * 1000).toISOString()}" title="${new Date(time * 1000).toUTCString()}">${ago(now, time)}</time>`;

const STYLE = `
:root { --paper: #FDFBF7; --ink: #0A2F1D; --secondary: #54635A; --action: #0A2F1D; --action-ink: #FDFBF7;
  --quiet: #ECEFE8; --line: #DFE4DC; --outline: #C5CEC6; --danger: #C42B1C; color-scheme: light; }
@media (prefers-color-scheme: dark) {
  :root { --paper: #121B16; --ink: #F0F1E9; --secondary: #AAB8AF; --action: #C0D8C7; --action-ink: #0A2F1D;
    --quiet: #25342B; --line: #3A493F; --outline: #506256; --danger: #FF6B5E; color-scheme: dark; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--paper); color: var(--ink); font: 14px/20px Inter, -apple-system, BlinkMacSystemFont, system-ui, sans-serif; }
header, nav, main { max-width: 760px; margin: 0 auto; padding: 0 16px; }
header { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; padding-top: 24px; flex-wrap: wrap; }
h1 { font-size: 22px; line-height: 28px; font-weight: 600; margin: 0; }
h2 { font-size: 14px; font-weight: 600; margin: 28px 0 8px; }
.meta, time { color: var(--secondary); font-size: 12px; }
.meta strong { color: var(--ink); font-weight: 600; }
img.icon { display: block; border-radius: 16px; object-fit: cover; }
nav { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 16px; padding-bottom: 12px; border-bottom: 1px solid var(--line); }
nav a { color: var(--secondary); text-decoration: none; padding: 5px 10px; border-radius: 999px; font-weight: 600; }
nav a.here { background: var(--quiet); color: var(--ink); }
.count { display: inline-block; min-width: 18px; padding: 0 5px; margin-left: 4px; border-radius: 999px; background: var(--action); color: var(--action-ink); font-size: 12px; line-height: 18px; text-align: center; }
main { padding-bottom: 48px; }
.row { display: flex; align-items: center; gap: 12px; padding: 11px 0; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.row .grow { flex: 1 1 240px; min-width: 0; }
.row .text { overflow-wrap: anywhere; }
.row .num { flex: 0 0 96px; text-align: right; font-variant-numeric: tabular-nums; }
.row .num .meta { display: block; }
/* On a narrow screen the numbers wrap under the name, and still end on the trailing edge. */
.row .grow + .num { margin-left: auto; }
.empty { color: var(--secondary); padding: 16px 0; }
.notice { margin: 16px 0 0; padding: 10px 14px; border-radius: 10px; background: var(--quiet); }
.notice.error { color: var(--danger); }
form.inline { display: inline; margin: 0; }
button, .button { font: inherit; font-weight: 600; border-radius: 999px; padding: 5px 14px; border: 1px solid var(--outline); background: transparent; color: var(--ink); cursor: pointer; }
button.primary { background: var(--action); color: var(--action-ink); border-color: var(--action); }
button.danger { background: var(--danger); color: #fff; border-color: var(--danger); }
details > summary { list-style: none; cursor: pointer; }
details > summary::-webkit-details-marker { display: none; }
details[open] > summary { display: none; }
.confirm { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
code { font: 13px/18px ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--quiet); padding: 2px 6px; border-radius: 6px; overflow-wrap: anywhere; }
label { display: block; font-weight: 600; margin: 16px 0 6px; }
input[type=text] { font: inherit; color: var(--ink); background: var(--paper); border: 1px solid var(--outline); border-radius: 8px; padding: 7px 10px; width: 100%; max-width: 360px; }
select { font: inherit; color: var(--ink); background: var(--paper); border: 1px solid var(--outline); border-radius: 8px; padding: 6px 8px; }
.choices label { font-weight: 400; margin: 6px 0; }
.fields { display: flex; gap: 12px; flex-wrap: wrap; align-items: flex-end; }
.fields label { margin-top: 0; }
.lead { margin: 0 0 12px; }
.filters { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; padding-bottom: 12px; border-bottom: 1px solid var(--line); }
.filters a { color: var(--secondary); text-decoration: none; padding: 5px 10px; border-radius: 999px; font-weight: 600; }
.filters a.here { background: var(--quiet); color: var(--ink); }
.filters .n { font-weight: 400; color: var(--secondary); margin-left: 4px; }
.filters details.copy { margin-left: auto; }
.filters details.copy[open], .filters details.wipe[open] { flex-basis: 100%; }
.filters details.wipe .confirm { padding-top: 8px; }
:target { scroll-margin-top: 16px; }
article:target { background: var(--quiet); box-shadow: -16px 0 0 var(--quiet), 16px 0 0 var(--quiet); }
textarea { box-sizing: border-box; width: 100%; min-height: 160px; font: 13px/18px ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--ink); background: var(--paper); border: 1px solid var(--outline); border-radius: 8px; padding: 8px 10px; }
article.feedback, article.error { display: flex; flex-direction: column; gap: 8px; padding: 12px 0; border-bottom: 1px solid var(--line); }
article .head, article .actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
article .head .grow { flex: 1 1 240px; min-width: 0; }
article .text { overflow-wrap: anywhere; }
article .actions .end { margin-left: auto; }
label.tag { display: flex; align-items: center; gap: 8px; margin: 0; font-weight: 400; font-size: 12px; color: var(--secondary); }
label.tag select { box-sizing: border-box; height: 32px; padding: 0 8px; }
article a, .notice a { color: var(--ink); }
article .actions a { font-weight: 600; text-decoration: none; padding: 0 4px; }
.pictures { display: flex; gap: 8px; flex-wrap: wrap; }
.pictures img { display: block; width: 64px; height: 64px; object-fit: cover; border-radius: 8px; background: var(--quiet); }
details.thread { font-size: 12px; line-height: 16px; }
details.thread > summary, details.thread[open] > summary { display: block; width: fit-content; color: var(--secondary); font-weight: 600; }
details.thread > summary::before { content: "▸\u00a0"; }
details.thread[open] > summary::before { content: "▾\u00a0"; }
details.thread .posts { margin-top: 8px; padding-left: 12px; border-left: 2px solid var(--line); display: flex; flex-direction: column; gap: 12px; }
details.thread .post { display: flex; flex-direction: column; gap: 4px; }
details.thread .post .text { font-size: 14px; line-height: 20px; }
`;

interface Page {
  title: string;
  here: string;
  body: string;
  /** An inline script, which the page's CSP allows by its hash. */
  script?: string;
}

/** The admin pages' CSP. A page with a script adds its hash. */
const ADMIN_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

async function layout(context: Context, viewer: Viewer | null, csrf: string, page: Page, notice: { message?: string | null; error?: string | null } = {}) {
  const network = await settings(context);
  let nav = "";
  let who = "";
  if (viewer) {
    const counts = await context.db
      .prepare(`SELECT (SELECT COUNT(*) FROM reports WHERE resolved IS NULL) AS reports, (SELECT COUNT(*) FROM feedback WHERE status = 'new') AS feedback,
        (SELECT COUNT(*) FROM app_errors) AS errors`)
      .first<{ reports: number; feedback: number; errors: number }>();
    const tabs: [string, string, number][] = [
      ["members", "Members", 0], ["invites", "Invite codes", 0],
      ["reports", "Reports", counts?.reports ?? 0], ["feedback", "Feedback", counts?.feedback ?? 0], ["errors", "Errors", counts?.errors ?? 0],
      ["usage", "Usage", 0], ["settings", "Settings", 0], ["log", "Log", 0],
    ];
    nav = `<nav>${tabs.map(([path, label, count]) =>
      `<a href="/admin/${path}"${page.here === path ? ' class="here" aria-current="page"' : ""}>${label}${count ? `<span class="count">${count}</span>` : ""}</a>`).join("")}</nav>`;
    const names = await usernames(context);
    // A console signs its owner in and out itself.
    if (csrf !== CONSOLE_CSRF) who = `<form class="inline" method="post" action="/admin/logout"><input type="hidden" name="csrf" value="${escape(csrf)}">
      <span class="meta">${escape(handle(names, viewer.fid))}</span> <button>Sign out</button></form>`;
  }
  const notices = [
    notice.message ? `<p class="notice" role="status">${escape(notice.message)}</p>` : "",
    notice.error ? `<p class="notice error" role="alert">${escape(notice.error)}</p>` : "",
  ].join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${escape(page.title)} · ${escape(network.name)}</title><style>${STYLE}</style></head>
<body><header><h1>${escape(network.name)}</h1>${who}</header>${nav}<main>${notices}${page.body}</main>${page.script ? `<script>${page.script}</script>` : ""}</body></html>`;
}

function htmlResponse(html: string, status = 200, headers: Record<string, string> = {}) {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": ADMIN_CSP,
      "x-content-type-options": "nosniff",
      // Not no-referrer: with it, browsers send Origin: null on form posts, which the same-site check refuses.
      "referrer-policy": "same-origin",
      ...headers,
    },
  });
}

const redirect = (location: string, headers: Record<string, string> = {}) =>
  new Response(null, { status: 303, headers: { location, "cache-control": "no-store", ...headers } });

function cookie(request: Request, value: string, maxAge: number) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

function cookieToken(request: Request) {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === COOKIE && value && /^[A-Za-z0-9_-]{20,100}$/.test(value)) return value;
  }
  return null;
}

async function signedOutPage(context: Context, message: string, status = 401) {
  const body = `<p>${escape(message)}</p><p class="meta">Open Manage Network in Fatline to sign in here.</p>`;
  return htmlResponse(await layout(context, null, "", { title: "Admin", here: "", body }), status);
}

/**
 * Where a sign-in link's `next` lands, for an app that opens a page of its own, such as an error from
 * Activity. Only these: anything else lands on Members. The link's #fragment, which the server never
 * sees, goes along with the browser, to the item.
 */
const LANDINGS: Record<string, string> = { errors: "/admin/errors", feedback: "/admin/feedback?show=all" };

/** GET /admin/login?token=&next=: trades a one-time link for a browser session. */
async function login(context: Context, request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return signedOutPage(context, "That link isn't valid.");
  const link = await context.db
    .prepare("DELETE FROM admin_links WHERE token = ? RETURNING fid, expires, network_key")
    .bind(await sha256Hex(token))
    .first<{ fid: number; expires: number; network_key: string | null }>();
  if (!link || link.expires < context.now) return signedOutPage(context, "That link has expired or was already used.");
  const member = await context.db.prepare("SELECT 1 FROM members WHERE fid = ?").bind(link.fid).first();
  if (!member || roleOf(context, link.fid) !== "admin") return signedOutPage(context, "Only the admin can use these pages.", 403);
  const session = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const csrf = base64url(crypto.getRandomValues(new Uint8Array(24)));
  // Only while the key that asked for the link is still live, checked in the statement that writes.
  const started = await context.db
    .prepare(`INSERT INTO admin_sessions (token, fid, csrf, expires, network_key) SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (${LIVE_KEY})`)
    .bind(await sha256Hex(session), link.fid, csrf, context.now + SESSION_LIFETIME, link.network_key)
    .run();
  if (started.meta.changes === 0) return signedOutPage(context, "That link has expired or was already used.");
  const next = LANDINGS[new URL(request.url).searchParams.get("next") ?? ""] ?? "/admin/members";
  return redirect(next, { "set-cookie": cookie(request, session, SESSION_LIFETIME) });
}

async function session(context: Context, request: Request): Promise<{ viewer: Viewer; csrf: string; token: string } | null> {
  const token = cookieToken(request);
  if (!token) return null;
  const hash = await sha256Hex(token);
  const row = await context.db
    .prepare(`SELECT s.fid, s.csrf, s.network_key FROM admin_sessions s JOIN members m ON m.fid = s.fid
      JOIN network_keys n ON n.key = s.network_key AND n.fid = s.fid AND n.revoked IS NULL
      JOIN device_keys d ON d.key = n.device_key AND d.revoked IS NULL
      WHERE s.token = ? AND s.expires > ?`)
    .bind(hash, context.now)
    .first<{ fid: number; csrf: string; network_key: string }>();
  // A session started by an admin who no longer is one ends here, and so does one whose device was
  // signed out, or whose FID has a new owner.
  if (!row || roleOf(context, row.fid) !== "admin") return null;
  return { viewer: { fid: row.fid, role: "admin", networkKey: row.network_key, browser: false }, csrf: row.csrf, token: hash };
}

function csrfField(csrf: string) {
  return `<input type="hidden" name="csrf" value="${escape(csrf)}">`;
}

function button(action: string, label: string, csrf: string, kind = "") {
  return `<form class="inline" method="post" action="${escape(action)}">${csrfField(csrf)}<button${kind ? ` class="${kind}"` : ""}>${escape(label)}</button></form>`;
}

/** A button that asks once more before doing something that can't be undone. */
function confirmButton(action: string, label: string, question: string, csrf: string) {
  return `<details><summary class="button">${escape(label)}</summary><form class="confirm" method="post" action="${escape(action)}">
    ${csrfField(csrf)}<span>${escape(question)}</span><button class="danger">${escape(label)}</button></form></details>`;
}

const person = (fid: number, username: string | null) =>
  `<strong>${escape(username ? `@${username}` : `!${fid}`)}</strong> <span class="meta">FID ${fid}</span>`;

/** The page that shows a welcome-back link, once: what it is, how long it's good, and the button that also signs their devices out. */
function linkPage(context: Context, csrf: string, fid: number, made: { link: string; expires: number; username: string | null }, signedOut: boolean): Page {
  const name = made.username ? `@${made.username}` : `!${fid}`;
  return {
    title: "Welcome-back link",
    here: "members",
    body: `<h2>Welcome-back link for ${escape(name)}</h2>
<p>Whoever opens this first is signed in as ${escape(name)}, so send it only to them, in a message you'd trust with that.</p>
<div class="row"><div class="grow"><code>${escape(made.link)}</code></div></div>
<ul><li>Good once, until ${escape(new Date(made.expires * 1000).toUTCString())}.</li>
<li>${webReady(context.env) ? "It opens Fatline on an iPhone, or the web app in a browser." : "It opens Fatline on an iPhone."}</li>
<li>Making a new one ends this one. It isn't shown again: leave this page and it's gone.</li>
<li>${signedOut ? `${escape(name)}'s devices are signed out, and their passkeys are gone.` : `${escape(name)}'s other devices stay signed in.`}</li></ul>
${signedOut ? "" : `<form class="inline" method="post" action="/admin/members/${fid}/welcome-back">${csrfField(csrf)}<input type="hidden" name="signOut" value="1">
<button class="danger">Sign out their devices, and make a new link</button></form>`}
<p><a href="/admin/members">Back to Members</a></p>`,
  };
}

/**
 * Which apps each member's devices run, by the newest live session of each network key that said
 * (sessions.app, appversion.ts): whose iPhone is on a build that's told to update, and who uses only the
 * Mac, which is told to use the web.
 */
async function appsByMember(context: Context): Promise<Map<number, Set<string>>> {
  const rows = await context.db
    .prepare(`SELECT s.fid, s.app FROM sessions s JOIN network_keys n ON n.key = s.network_key AND n.revoked IS NULL
      WHERE s.expires > ?1 AND s.app IS NOT NULL AND s.rowid = (SELECT t.rowid FROM sessions t
        WHERE t.network_key = s.network_key AND t.expires > ?1 AND t.app IS NOT NULL ORDER BY t.expires DESC, t.rowid DESC LIMIT 1)`)
    .bind(context.now)
    .all<{ fid: number; app: string }>();
  const apps = new Map<number, Set<string>>();
  for (const row of rows.results) apps.set(row.fid, (apps.get(row.fid) ?? new Set()).add(row.app));
  return apps;
}

/** What a member's apps mean now the network has left Farcaster, or null when none has said. */
function readiness(apps: Set<string> | undefined): "ready" | "old" | "mac" | null {
  if (!apps?.size) return null;
  if (apps.has("iphone-old")) return "old";
  if (apps.has("iphone")) return "ready";
  return apps.has("mac") ? "mac" : null;
}

/** " · iPhone ready", for a member's line on Members. What needs the admin is in bold. */
function appWords(apps: Set<string> | undefined): string {
  const mac = apps?.has("mac") ? " · Mac too" : "";
  switch (readiness(apps)) {
    case "old": return ` · <strong>iPhone on an older build</strong>${mac}`;
    case "ready": return ` · iPhone ready${mac}`;
    case "mac": return " · <strong>Mac only</strong>";
    default: return "";
  }
}

async function membersPage(context: Context, viewer: Viewer, csrf: string): Promise<Page> {
  const members = await context.db
    .prepare("SELECT fid, username, display_name, joined FROM members ORDER BY joined, fid")
    .all<{ fid: number; username: string | null; display_name: string; joined: number }>();
  // Who has saved a passkey: the admin asks the rest (the passkey prompt in Settings).
  const keyed = new Map((await context.db.prepare("SELECT fid, MAX(used) AS used FROM passkeys GROUP BY fid").all<{ fid: number; used: number | null }>()).results.map((row) => [row.fid, row.used]));
  const blocked = await context.db.prepare("SELECT fid, username, blocked FROM blocks ORDER BY blocked DESC")
    .all<{ fid: number; username: string | null; blocked: number }>();
  const apps = await appsByMember(context);
  const memberRows = members.results.map((row) => {
    const name = row.username ? `@${row.username}` : `!${row.fid}`;
    // No account has a phrase: the way back in is a passkey, or a welcome-back link (welcomeback.ts).
    const back = confirmButton(`/admin/members/${row.fid}/welcome-back`, "Welcome-back link",
      `Make a link that signs ${name} in on a new device? Whoever opens it first gets in as them, so send it only to them. It's good once, for a day.`, csrf);
    // The admin signs themselves out with a welcome-back link in hand, from its page.
    const signOut = row.fid === viewer.fid ? "" : confirmButton(`/admin/members/${row.fid}/sign-out`, "Sign out everywhere",
      `Sign ${name} out on every device? Their posts stay. Their passkeys go too, so they'll need a welcome-back link from you to sign in again.`, csrf);
    const action = row.fid === viewer.fid || roleOf(context, row.fid) === "admin"
      ? `${back}${signOut}<span class="meta">Admin</span>`
      : back + signOut + confirmButton(`/admin/members/${row.fid}/remove`, "Remove",
        `Remove ${name}? Their posts, replies, and likes are deleted, and they can't come back until you unblock them.`, csrf);
    return `<div class="row"><div class="grow">${person(row.fid, row.username)}${row.display_name ? ` <span>${escape(row.display_name)}</span>` : ""}
      <div class="meta">Joined ${when(context.now, row.joined)} · ${!keyed.has(row.fid) ? "No passkey" : keyed.get(row.fid) ? "Passkey saved and checked" : "Passkey saved, not checked"}${appWords(apps.get(row.fid))}</div></div>${action}</div>`;
  }).join("");
  const blockedRows = blocked.results.map((row) => `<div class="row"><div class="grow">${person(row.fid, row.username)}
      <div class="meta">Blocked ${when(context.now, row.blocked)}</div></div>${button(`/admin/blocks/${row.fid}/unblock`, "Unblock", csrf)}</div>`).join("");
  return {
    title: "Members",
    here: "members",
    body: `<h2>${members.results.length} ${members.results.length === 1 ? "member" : "members"}</h2>
      <p class="meta">${members.results.filter((row) => keyed.has(row.fid)).length} of ${members.results.length} have saved a passkey, and ${members.results.filter((row) => keyed.get(row.fid)).length} have checked one: the passkey answered from their app, and this network checked the answer.</p>${memberRows}
      ${blocked.results.length ? `<h2>Blocked</h2>${blockedRows}` : ""}`,
  };
}

async function invitesPage(context: Context, csrf: string): Promise<Page> {
  const rows = await context.db.prepare(admin.INVITES_SQL).all<admin.InviteRow>();
  const live = (row: admin.InviteRow) => row.revoked === null && (row.expires === null || row.expires > context.now) && (row.uses_left === null || row.uses_left > 0);
  const describe = (row: admin.InviteRow) => {
    if (row.revoked !== null) return "Revoked";
    if (row.expires !== null && row.expires <= context.now) return "Expired";
    if (row.uses_left === 0) return "Used up";
    const uses = row.uses_left === null ? "Unlimited uses" : `${row.uses_left} ${row.uses_left === 1 ? "use" : "uses"} left`;
    return `${uses}${row.expires ? `, expires ${new Date(row.expires * 1000).toUTCString().slice(5, 16)}` : ""}`;
  };
  // Who it's for, and who used it last, when either is known.
  const who = (row: admin.InviteRow) => [
    row.for_username ? `for @${row.for_username}'s Farcaster account, which opens nothing now` : row.note ? `for ${row.note}` : "",
    row.used_by ? `last used by ${row.used_by_username ? `@${row.used_by_username}` : `FID ${row.used_by}`}` : "",
  ].filter(Boolean).map((part) => ` · ${escape(part)}`).join("");
  const list = rows.results.length
    ? rows.results.map((row) => `<div class="row"><div class="grow"><code>${escape(admin.inviteLink(context, row.code))}</code>
        <div class="meta">${describe(row)}${who(row)} · used ${row.used} ${row.used === 1 ? "time" : "times"} · made ${when(context.now, row.created)}</div></div>
        ${live(row) ? button(`/admin/invites/${encodeURIComponent(row.code)}/revoke`, "Revoke", csrf) : ""}</div>`).join("")
    : `<p class="empty">No codes yet.</p>`;
  const form = `<form method="post" action="/admin/invites">${csrfField(csrf)}<div class="fields">
      <div><label for="for">Who it’s for</label><input type="text" id="for" name="for" maxlength="40" placeholder="A name, for you"></div>
      <div><label for="uses">Uses</label><select id="uses" name="uses"><option value="1">One person</option><option value="5">5 people</option><option value="unlimited">Anyone with it</option></select></div>
      <div><label for="expires">Expires</label><select id="expires" name="expires"><option value="never">Never</option><option value="1">In a day</option><option value="7">In a week</option><option value="30">In 30 days</option></select></div>
      <div><button class="primary">Make a code</button></div></div></form>`;
  return {
    title: "Invite codes", here: "invites",
    body: `<h2>New code</h2><p class="meta">A code lets someone open an account here, with a username of their own.</p>${form}<h2>Codes</h2>${list}`,
  };
}

async function reportsPage(context: Context, csrf: string): Promise<Page> {
  const rows = await context.db
    .prepare(`SELECT r.id, r.post, r.post_fid, r.fid, r.note, r.created, r.resolved, p.text, p.mentions, p.deleted
      FROM reports r LEFT JOIN posts p ON p.hash = r.post ORDER BY r.resolved IS NOT NULL, r.created DESC LIMIT 200`)
    .all<{ id: number; post: string; post_fid: number; fid: number; note: string; created: number; resolved: number | null;
      text: string | null; mentions: string | null; deleted: number | null }>();
  const names = await usernames(context);
  const name = (fid: number) => handle(names, fid);
  const list = rows.results.length
    ? rows.results.map((row) => {
      const mentions = row.mentions ? (JSON.parse(row.mentions) as { fid: number; position: number }[]) : [];
      const text = row.text !== null && row.deleted === null
        ? joinMentions({ text: row.text, fids: mentions.map((mention) => mention.fid), positions: mentions.map((mention) => mention.position) }, names)
        : null;
      return `<div class="row"><div class="grow"><div class="text">${text !== null ? `<strong>${escape(name(row.post_fid))}</strong> ${escape(text)}` : `<span class="meta">The post is gone.</span>`}</div>
        <div class="meta">Reported by ${escape(name(row.fid))} ${when(context.now, row.created)}${row.note ? `: “${escape(row.note)}”` : ""}</div></div>
        ${row.resolved === null ? button(`/admin/reports/${row.id}/resolve`, "Done", csrf) : `<span class="meta">Done</span>`}
        ${row.resolved === null && text !== null
          ? confirmButton(`/admin/posts/${row.post}/delete`, "Delete post", "Delete this post? Replies to it stay, under a placeholder.", csrf)
          : ""}
        ${row.resolved === null && text !== null && row.post_fid !== context.adminFid
          ? confirmButton(`/admin/members/${row.post_fid}/remove`, `Remove ${name(row.post_fid)}`, "Their posts, replies, and likes are deleted, and they're blocked.", csrf)
          : ""}</div>`;
    }).join("")
    : `<p class="empty">No reports.</p>`;
  return { title: "Reports", here: "reports", body: `<h2>Reports</h2>${list}` };
}

async function settingsPage(context: Context, csrf: string): Promise<Page> {
  const current = await settings(context);
  const icon = await iconPath(context);
  const counts = await context.db
    .prepare(`SELECT (SELECT COUNT(*) FROM members) AS members,
      (SELECT COUNT(*) FROM posts WHERE parent IS NULL AND deleted IS NULL) AS posts,
      (SELECT COUNT(*) FROM posts WHERE parent IS NOT NULL) AS replies`)
    .first<{ members: number; posts: number; replies: number }>();
  const radio = (value: string, label: string) =>
    `<label><input type="radio" name="retention" value="${value}"${current.retention === value ? " checked" : ""}> ${label}</label>`;
  const feedbackChoice = (value: string, label: string) =>
    `<label><input type="radio" name="feedback" value="${value}"${current.feedback === (value === "on") ? " checked" : ""}> ${label}</label>`;
  const feedbackField = `<label>Feedback</label><div class="choices">${feedbackChoice("on", "On: posts that start with @feedback are saved on the Feedback tab")}${feedbackChoice("off", "Off")}</div>
      <p class="meta">Each comes with the posts above it and their pictures. Members see feedback first when they type @, and its like says the post was saved. A saved post stays until you delete it, even after the post itself is gone. Turning this off keeps what's saved.</p>`;
  const screenshotChoice = (value: string, label: string) =>
    `<label><input type="radio" name="screenshots" value="${value}"${current.screenshots === value ? " checked" : ""}> ${label}</label>`;
  const screenshotsField = `<label>Screenshots</label><div class="choices">${screenshotChoice("allowed", "Allowed")}${screenshotChoice("names", "Hide names and profile pictures: a screenshot shows the posts, not who wrote them")}${screenshotChoice("posts", "Hide posts: a screenshot shows a card in place of the feed")}</div>
      <p class="meta">Screen recordings get the same. Members need the iPhone app on iOS 27 or later. Admins' own screenshots show everything, for reporting bugs. Nothing stops a photo of the screen.</p>`;
  const nudgeChoice = (value: string, label: string) =>
    `<label><input type="radio" name="passkeyNudge" value="${value}"${(current.passkeyNudge !== null) === (value === "on") ? " checked" : ""}> ${label}</label>`;
  const nudgeField = `<label>Passkey prompt</label><div class="choices">${nudgeChoice("off", "Off")}${nudgeChoice("on", "On: a member with no passkey sees a full-screen prompt to save one, the next time they open the app")}</div>
      <p class="meta">${current.passkeyNudge !== null ? `On since ${when(context.now, current.passkeyNudge)}. ` : ""}Each member sees it once, and can say Not Now. To show it again to those who did, turn it off, save, and turn it on. Members page says who has a passkey. Needs an iPhone app that knows passkeys; older ones show nothing.</p>`;
  const body = `<form method="post" action="/admin/settings">${csrfField(csrf)}
      <label for="name">Name</label><input type="text" id="name" name="name" maxlength="64" value="${escape(current.name === context.host ? "" : current.name)}" placeholder="${escape(context.host)}">
      <label>Keep posts</label><div class="choices">${radio("forever", "Forever")}${radio("30 days", "For 30 days, then delete them")}${radio("14 days", "For 14 days, then delete them")}</div>
      <p class="meta">Fewer days deletes older posts and replies within the hour, for good.</p>
      ${feedbackField}
      ${screenshotsField}
      ${nudgeField}
      <p><button class="primary">Save</button></p></form>
    <h2>Picture</h2>
    ${context.env.MEDIA ? `<p class="meta">Shown in the apps and on the invite page in place of the first letter. A square PNG or JPEG, 512 pixels or more, up to 2 MB.</p>
    ${icon ? `<p><img class="icon" src="${escape(icon)}" width="64" height="64" alt="The network's picture"></p>` : ""}
    <form method="post" action="/admin/icon" enctype="multipart/form-data">${csrfField(csrf)}
      <input type="file" name="icon" accept="image/png,image/jpeg,image/gif" required>
      <p><button class="primary">${icon ? "Replace" : "Upload"}</button></p></form>
    ${icon ? button("/admin/icon/remove", "Remove picture", csrf) : ""}` : PICTURES_OFF}
    <h2>Storage</h2><p class="meta">${counts?.members ?? 0} members · ${counts?.posts ?? 0} posts · ${counts?.replies ?? 0} replies.</p>
    <h2>Set when it's deployed</h2><p class="meta">Pictures ${context.env.MEDIA ? "on" : "off"} · Stories ${storiesOn(context.env) ? "on" : "off"} · Fatline on the web ${webOn(context.env) ? "on" : "off"} · Oldest Mac app ${escape(context.env.MINIMUM_MAC_VERSION?.trim() || "any")}. Changing one is a deploy.</p>
    ${current.leftFarcaster === null ? "" : `<h2>Farcaster</h2><p class="meta">Left Farcaster ${when(context.now, current.leftFarcaster)}. Every account here is this network's own, and apps check posts against the devices it let in.</p>`}
    ${(counts?.posts ?? 0) + (counts?.replies ?? 0) > 0 ? `<h2>Delete all posts</h2>
    <p class="meta">Every post and reply goes, with its pictures, likes, and reports. Members, invites, and settings stay. This can't be undone.</p>
    <details><summary class="button">Delete all posts</summary>
      <form method="post" action="/admin/settings/delete-posts">${csrfField(csrf)}
        <label for="confirm-name">Type “${escape(current.name)}” to confirm</label>
        <input type="text" id="confirm-name" name="confirm" autocomplete="off" required>
        <p><button class="danger">Delete all posts</button></p></form></details>` : ""}`;
  return { title: "Settings", here: "settings", body };
}

const feedbackLink = (show: Show) => (show === "new" ? "/admin/feedback" : `/admin/feedback?show=${show}`);

/**
 * The Feedback tab's script: a tag's form goes as soon as the tag changes, and Copy for Claude copies
 * the list's Markdown. Without it, the tag has a Save button and Copy for Claude shows the text to copy.
 */
const FEEDBACK_SCRIPT = `document.addEventListener("change", (event) => {
  const select = event.target;
  if (select instanceof HTMLSelectElement && "submit" in select.dataset) select.form.requestSubmit();
});
const copy = document.getElementById("copy");
copy?.addEventListener("click", async (event) => {
  const box = copy.parentElement;
  if (box.open) return;
  event.preventDefault();
  try {
    await navigator.clipboard.writeText(box.querySelector("textarea").value);
    copy.textContent = copy.dataset.done;
  } catch {
    box.open = true;
  }
});`;

/** Posts that said @feedback, kept until an admin deletes them (feedback.ts). */
async function feedbackPage(context: Context, csrf: string, showText: string | null): Promise<Page> {
  const show = showOf(showText);
  const db = context.db;
  const totals = await db
    .prepare(`SELECT COUNT(*) AS everything, COALESCE(SUM(status = 'new'), 0) AS fresh, COALESCE(SUM(status = 'fixed'), 0) AS fixed,
      COALESCE(SUM(tag = 'bug'), 0) AS bugs, COALESCE(SUM(tag = 'idea'), 0) AS ideas, COALESCE(SUM(status IN ('done', 'wont')), 0) AS closed FROM feedback`)
    .first<{ everything: number; fresh: number; fixed: number; bugs: number; ideas: number; closed: number }>();
  const count: Record<Show, number> = {
    new: totals?.fresh ?? 0, fixed: totals?.fixed ?? 0, bugs: totals?.bugs ?? 0, ideas: totals?.ideas ?? 0, done: totals?.closed ?? 0, all: totals?.everything ?? 0,
  };
  const rows = await readFeedback(context, show);
  const { feedback: on, name } = await settings(context);
  const links = await mediaLinks(context);
  const origin = networkOrigin(context.host);
  const hidden = `${csrfField(csrf)}<input type="hidden" name="show" value="${show}">`;
  const action = (row: FeedbackRow, what: string, label: string, kind = "") =>
    `<form class="inline" method="post" action="/admin/feedback/${row.post}/${what}">${hidden}<button${kind ? ` class="${kind}"` : ""}>${escape(label)}</button></form>`;
  const pictures = (ids: string[]) => ids.length
    ? `<div class="pictures">${ids.map((id, index) => `<a href="${escape(links.link(id, "display"))}" target="_blank" rel="noopener"><img src="${escape(links.link(id, "thumb"))}" width="64" height="64" alt="Picture ${index + 1} of ${ids.length}"></a>`).join("")}</div>`
    : "";
  const linkList = (urls: string[]) => urls.length
    ? `<div class="meta">${urls.map((url) => `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(url)}</a>`).join(" · ")}</div>`
    : "";
  const savedPost = (saved: SavedPost) => `<div class="post"><div><strong>${escape(at(saved.username))}</strong> <span class="meta">${day(saved.time)}${saved.depth < 0 ? " · quoted" : ""}</span></div>
    ${saved.gone ? `<div class="meta">Deleted.</div>` : `<div class="text">${escape(saved.text)}</div>${pictures(saved.pictures)}${linkList(saved.links)}`}</div>`;

  const item = (row: FeedbackRow) => {
    const { self, above, quoted } = partsOf(row);
    const label = [above.length ? `${above.length} ${above.length === 1 ? "post" : "posts"} above` : "", quoted.length ? `${quoted.length} quoted` : ""]
      .filter(Boolean).join(", ");
    const thread = above.length || quoted.length
      ? `<details class="thread"${above.length + quoted.length <= 2 ? " open" : ""}><summary>Conversation, ${label}</summary><div class="posts">${[...above, ...quoted].map(savedPost).join("")}</div></details>`
      : "";
    const options = [["", "None"], ["bug", "Bug"], ["idea", "Idea"], ["other", "Other"]]
      .map(([value, text]) => `<option value="${value}"${(row.tag ?? "") === value ? " selected" : ""}>${text}</option>`).join("");
    const tag = `<form class="inline" method="post" action="/admin/feedback/${row.post}/tag">${hidden}<label class="tag">Tag <select name="tag" data-submit>${options}</select></label><noscript class="save"> <button>Save</button></noscript></form>`;
    const since = `<span class="meta">${STATUS_NAMES[row.status] ?? row.status}${row.closed ? ` ${day(row.closed)}` : ""}</span>`;
    // Fixed waits for the build to go out, then gets its one reply, which marks it done.
    const reply = `<details><summary class="button">Reply</summary><form class="confirm" method="post" action="/admin/feedback/${row.post}/reply">${hidden}<input type="text" name="reply" maxlength="1024" aria-label="Reply as feedback, under the post"><button class="primary">Send</button></form></details>`;
    const status = row.status === "new"
      ? `${action(row, "fixed", "Fixed")}${action(row, "done", "Done", "primary")}${action(row, "wont", "Won't do")}`
      : row.status === "fixed"
        ? `${since}${row.reply ? "" : reply}${action(row, "done", "Done")}${action(row, "reopen", "Back to New")}`
        : `${since}${action(row, "reopen", "Back to New")}`;
    const note = `<details><summary class="button">${row.note ? "Edit note" : "Note"}</summary><form class="confirm" method="post" action="/admin/feedback/${row.post}/note">${hidden}<input type="text" name="note" maxlength="300" value="${escape(row.note)}" aria-label="Note"><button class="primary">Save</button></form></details>`;
    const replied = row.reply === null ? ""
      : row.reply_text === null
        ? `<div class="meta"><strong>Replied as @feedback.</strong> The reply is gone from the network now.</div>`
        : `<div class="meta"><strong>Replied as @feedback${row.reply_time ? ` ${day(row.reply_time)}` : ""}:</strong> ${escape(row.reply_text)}</div>`;
    return `<article class="feedback" id="f${row.post}">
      <div class="head"><div class="grow"><strong>${escape(at(self.username))}</strong> <span class="meta">FID ${row.fid} · ${when(context.now, row.saved)} · ${above.length ? "a reply" : "a post"}</span></div>${tag}</div>
      <div class="text">${escape(self.text)}</div>${pictures(self.pictures)}${linkList(self.links)}${thread}
      ${row.note ? `<div class="meta"><strong>Note:</strong> ${escape(row.note)}</div>` : ""}${replied}
      ${row.here ? "" : `<div class="meta">Gone from the network${row.gone ? ` since ${day(row.gone)}` : ""}. This is the saved copy.</div>`}
      <div class="actions">${status}${note}${row.here ? `<a href="${escape(`${origin}/p/${row.post}`)}">Open post</a>` : ""}<span class="end">${confirmButton(`/admin/feedback/${row.post}/delete`, "Delete", "Delete this copy and its pictures? The post isn't touched.", csrf)}</span></div>
    </article>`;
  };

  const markdown = feedbackMarkdown(name, show, rows, links);

  const filters = `<div class="filters">${SHOWS.map(([id, label]) =>
    `<a href="${feedbackLink(id)}"${id === show ? ' class="here" aria-current="page"' : ""}>${label}<span class="n">${count[id]}</span></a>`).join("")}
    ${rows.length ? `<details class="copy"><summary class="button" id="copy" data-done="Copied ${rows.length}">Copy for Claude</summary><textarea readonly aria-label="Feedback as Markdown">${escape(markdown)}</textarea></details>
    ${deleteAll("/admin/feedback/delete-all", rows.length === 1 ? "Delete this copy and its pictures? The post isn't touched." : `Delete these ${rows.length} copies and their pictures? The posts aren't touched.`,
      `${hidden}<input type="hidden" name="posts" value="${rows.map((row) => row.post).join(",")}">`)}` : ""}</div>`;
  const off = on ? "" : count.all
    ? `<p class="notice">Feedback is off, so new posts aren't saved. What's here stays. <a href="/admin/settings">Settings</a></p>`
    : `<p class="notice">Feedback is off. Turn it on in <a href="/admin/settings">Settings</a>, and posts that start with @feedback are saved here.</p>`;
  const list = rows.length ? rows.map(item).join("") : `<p class="empty">${show === "new" ? "Nothing new." : "Nothing here."}</p>`;
  return {
    title: "Feedback",
    here: "feedback",
    body: `<h2>Feedback</h2><p class="meta lead">Posts that said @feedback, with the posts above them and their pictures. Kept until you delete them, after the posts are gone. Fixed waits for its build; once it's out, Reply posts one reply under the post, as feedback, and marks it done.</p>${off}${filters}${list}`,
    script: FEEDBACK_SCRIPT,
  };
}

/** Delete all, which asks once more, for what a queue lists. `fields` are its hidden inputs, the CSRF token among them. */
function deleteAll(action: string, question: string, fields: string) {
  return `<details class="wipe"><summary class="button">Delete all</summary><form class="confirm" method="post" action="${escape(action)}">
    ${fields}<span>${escape(question)}</span><button class="danger">Delete all</button></form></details>`;
}

/** Errors members' apps showed, newest first, kept until the admin deletes them (errors.ts). */
async function errorsPage(context: Context, csrf: string): Promise<Page> {
  const rows = await recentErrors(context, ERRORS_SHOWN);
  const names = await usernames(context);
  const { name } = await settings(context);
  const item = (row: (typeof rows)[number]) => {
    const detail = errorDetail(row);
    return `<article class="error" id="e${row.id}">
      <div class="head"><div class="grow"><strong>${escape(handle(names, row.fid))}</strong> <span class="meta">FID ${row.fid} · ${when(context.now, row.time)}</span></div></div>
      <div class="text">${escape(row.message)}</div>${detail ? `<div class="meta">${escape(detail)}</div>` : ""}
    </article>`;
  };
  const markdown = errorsMarkdown(name, rows, names);
  const bar = rows.length
    ? `<div class="filters"><span class="meta">${rows.length === ERRORS_SHOWN ? `The newest ${ERRORS_SHOWN}` : rows.length === 1 ? "1 error" : `${rows.length} errors`}</span>
      <details class="copy"><summary class="button" id="copy" data-done="Copied ${rows.length}">Copy for Claude</summary><textarea readonly aria-label="Errors as Markdown">${escape(markdown)}</textarea></details>
      ${deleteAll("/admin/errors/delete-all", rows.length === 1 ? "Delete this error?" : `Delete these ${rows.length} errors?`,
        `${csrfField(csrf)}<input type="hidden" name="oldest" value="${rows.at(-1)!.id}"><input type="hidden" name="newest" value="${rows[0]!.id}">`)}</div>`
    : "";
  return {
    title: "Errors",
    here: "errors",
    body: `<h2>Errors</h2><p class="meta lead">What members' iPhone apps showed when something went wrong on this network, newest first, with the request and build. Not when they were offline. Kept until you delete them, the newest 1,000 at most.</p>${bar}${rows.length ? rows.map(item).join("") : `<p class="empty">No errors.</p>`}`,
    script: FEEDBACK_SCRIPT,
  };
}

/** Who reads the most, so the admin sees which members' apps cost the database the most. */
async function usagePage(context: Context): Promise<Page> {
  const members = await readUsage(context);
  const count = (value: number) => value.toLocaleString("en-US");
  const cell = (rows: number, reads: number) =>
    `<div class="num">${count(rows)}${reads ? `<span class="meta">${count(reads)} ${reads === 1 ? "read" : "reads"}</span>` : ""}</div>`;
  const list = members.map((member) =>
    `<div class="row"><div class="grow">${person(member.fid, member.username)}</div>${member.rows.map((rows, index) => cell(rows, member.reads[index]!)).join("")}</div>`).join("");
  const head = `<div class="row"><div class="grow meta">Database rows read</div>${["Today", "7 days", `${READS_KEPT_DAYS} days`].map((label) => `<div class="num meta">${label}</div>`).join("")}</div>`;
  const limit = dailyReadsOn(context.env) ? `Each member can read ${count(DAILY.reads)} rows a day.` : "This network has no daily limit on reads.";
  return {
    title: "Usage",
    here: "usage",
    body: `<h2>Usage</h2><p class="meta lead">The database rows each member's reads took, and how many reads that was, most in the last 7 days first. Days are UTC. A read counts once it takes more than ${FREE_READ} rows, so answers from the cache and unchanged feeds don't. Kept ${READS_KEPT_DAYS} days. ${limit}</p>${
      members.length ? head + list : `<p class="empty">Nothing counted yet.</p>`}`,
  };
}

async function logPage(context: Context): Promise<Page> {
  const rows = await context.db.prepare("SELECT time, admin, action, detail FROM admin_log ORDER BY id DESC LIMIT 200")
    .all<{ time: number; admin: number | null; action: string; detail: string }>();
  const names = await usernames(context);
  const name = (fid: unknown) => (typeof fid === "number" ? handle(names, fid) : "");
  const list = rows.results.length
    ? rows.results.map((row) => {
      const detail = JSON.parse(row.detail) as Record<string, unknown>;
      const subject = detail.fid !== undefined ? ` ${name(detail.fid)}` : detail.code ? ` ${detail.code}` : "";
      const who = row.admin === null ? "Someone" : name(row.admin);
      return `<div class="row"><div class="grow">${escape(who)} ${escape(row.action)}${escape(subject)}</div>${when(context.now, row.time)}</div>`;
    }).join("")
    : `<p class="empty">Nothing yet.</p>`;
  return { title: "Log", here: "log", body: `<h2>Log</h2>${list}` };
}

const DAY = 24 * 60 * 60;

/**
 * What a form's result says. A form sends the browser back with a code, such as `?message=saved` or
 * `?error=name-too-long`, and only these words show, so a link can't put its own on the page.
 */
const MESSAGES = new Map([
  ["removed", "Removed. Their posts are gone, and they're blocked."],
  ["post-deleted", "Deleted the post."],
  ["signed-out", "Signed out everywhere. Their posts stay."],
  ["unblocked", "Unblocked. They can ask to join again."],
  ["made", "Made a code. It's the first one under Codes."],
  ["revoked", "Revoked."],
  ["resolved", "Marked done."],
  ["marked-wont", "Marked won't do."],
  ["reopened", "Back in New."],
  ["marked-fixed", "Marked fixed. Reply once the fix is out."],
  ["feedback-replied", "Replied as feedback, under the post, and marked done."],
  ["feedback-gone", "The post is gone, so there was nothing to reply under. Marked done."],
  ["feedback-deleted", "Deleted the copy and its pictures. The post isn't touched."],
  ["feedback-cleared", "Deleted them and their pictures. The posts aren't touched."],
  ["errors-cleared", "Deleted them."],
  ["picture-saved", "Picture saved."],
  ["picture-removed", "Picture removed."],
  ["saved", "Saved."],
  ["deleted-all", "Deleted every post and reply. Members, invites, and settings stay."],
]);

/** Shown after a form whose action failed for a reason without a code of its own (http.ts). */
const FAILED = "That didn't work. Reload the page and try again.";

/** Runs a form's action. Returns where to go afterward with the code of the message to show there, or null for a form that isn't here. */
async function act(context: Context, viewer: Viewer, path: string, form: FormData): Promise<{ back: string; message: string } | null> {
  let match: RegExpExecArray | null;
  if ((match = /^\/admin\/members\/(\d{1,16})\/remove$/.exec(path))) {
    await admin.remove(context, viewer, match[1]!);
    return { back: "/admin/members", message: "removed" };
  }
  if ((match = /^\/admin\/members\/(\d{1,16})\/sign-out$/.exec(path))) {
    await admin.signOut(context, viewer, match[1]!);
    return { back: "/admin/members", message: "signed-out" };
  }
  if ((match = /^\/admin\/blocks\/(\d{1,16})\/unblock$/.exec(path))) {
    await admin.unblock(context, viewer, match[1]!);
    return { back: "/admin/members", message: "unblocked" };
  }
  if (path === "/admin/invites") {
    const uses = String(form.get("uses") ?? "1");
    const expires = String(form.get("expires") ?? "never");
    // "@sam" locks it to an account; anything else is a name for the list.
    const typed = String(form.get("for") ?? "").trim();
    await admin.makeInvite(context, viewer, {
      uses: uses === "unlimited" ? null : Math.max(1, Number(uses) || 1),
      expires: expires === "never" ? null : context.now + (Number(expires) || 1) * DAY,
      ...(typed.startsWith("@") ? { for: typed } : { note: textField(typed, "for", TEXT.inviteNote) }),
    });
    return { back: "/admin/invites", message: "made" };
  }
  if ((match = /^\/admin\/invites\/([A-Za-z0-9\-._~%]{1,400})\/revoke$/.exec(path))) {
    const code = decodePart(match[1]!);
    if (code === null) return null;
    await admin.revokeInvite(context, viewer, code);
    return { back: "/admin/invites", message: "revoked" };
  }
  if ((match = /^\/admin\/posts\/(0x[0-9a-f]{40})\/delete$/.exec(path))) {
    await admin.deletePost(context, viewer, match[1]!);
    return { back: "/admin/reports", message: "post-deleted" };
  }
  if ((match = /^\/admin\/reports\/(\d{1,16})\/resolve$/.exec(path))) {
    await admin.resolveReport(context, viewer, match[1]!);
    return { back: "/admin/reports", message: "resolved" };
  }
  if (path === "/admin/icon") {
    await saveIcon(context, viewer, form.get("icon"));
    return { back: "/admin/settings", message: "picture-saved" };
  }
  if (path === "/admin/icon/remove") {
    await removeIcon(context, viewer);
    return { back: "/admin/settings", message: "picture-removed" };
  }
  if (path === "/admin/settings/delete-posts") {
    await admin.deleteAllPosts(context, viewer, String(form.get("confirm") ?? ""));
    return { back: "/admin/settings", message: "deleted-all" };
  }
  if (path === "/admin/settings") {
    const feedback = form.get("feedback");
    const screenshots = form.get("screenshots");
    const passkeyNudge = form.get("passkeyNudge");
    await admin.changeSettings(context, viewer, {
      passkeyNudge: passkeyNudge === null ? undefined : passkeyNudge === "on",
      name: String(form.get("name") ?? "").trim(),
      retention: form.get("retention") ?? undefined,
      feedback: feedback === null ? undefined : feedback === "on",
      screenshots: screenshots ?? undefined,
    });
    return { back: "/admin/settings", message: "saved" };
  }
  if (path === "/admin/feedback/delete-all") {
    await deleteFeedbackList(context, viewer, String(form.get("posts") ?? "").split(",").filter(Boolean));
    return { back: feedbackLink(showOf(form.get("show"))), message: "feedback-cleared" };
  }
  if (path === "/admin/errors/delete-all") {
    await deleteErrors(context, viewer, Number(form.get("oldest")), Number(form.get("newest")));
    return { back: "/admin/errors", message: "errors-cleared" };
  }
  if ((match = /^\/admin\/feedback\/(0x[0-9a-f]{40})\/(done|fixed|wont|reopen|reply|tag|note|delete)$/.exec(path))) {
    const post = match[1]!;
    const back = feedbackLink(showOf(form.get("show")));
    switch (match[2]) {
      case "delete":
        await deleteFeedback(context, viewer, post);
        return { back, message: "feedback-deleted" };
      case "tag":
        await setFeedbackTag(context, post, String(form.get("tag") ?? ""));
        return { back, message: "saved" };
      case "note":
        await setFeedbackNote(context, post, textField(String(form.get("note") ?? ""), "note", TEXT.feedbackNote) ?? "");
        return { back, message: "saved" };
      case "reply": {
        const answer = await replyToFeedback(context, viewer.fid, post, String(form.get("reply") ?? ""));
        return { back, message: answer.posted ? "feedback-replied" : "feedback-gone" };
      }
      default: {
        const status: FeedbackStatus = match[2] === "done" ? "done" : match[2] === "fixed" ? "fixed" : match[2] === "wont" ? "wont" : "new";
        await setFeedbackStatus(context, post, status);
        return { back, message: status === "done" ? "resolved" : status === "fixed" ? "marked-fixed" : status === "wont" ? "marked-wont" : "reopened" };
      }
    }
  }
  return null;
}

async function notFoundPage(context: Context, viewer: Viewer, csrf: string) {
  return htmlResponse(await layout(context, viewer, csrf, { title: "Not found", here: "", body: "<p>Not found.</p>" }), 404);
}

/** Everything under /admin. */
/** The admin pages. `operator` is the admin as a console serves them (console.ts), with no sign-in here. */
export async function adminPages(context: Context, request: Request, path: string, operator: Viewer | null = null): Promise<Response> {
  if (path === "/admin/login" && request.method === "GET" && !operator) return login(context, request);
  const signedIn = operator ? { viewer: operator, csrf: CONSOLE_CSRF, token: "" } : await session(context, request);
  if (!signedIn) return signedOutPage(context, "You're not signed in.");
  const { viewer, csrf } = signedIn;

  if (request.method === "POST") {
    // The console checked where the form came from before it passed it on.
    const origin = operator ? null : request.headers.get("origin");
    const limit = path === "/admin/icon" ? MAX_ICON_BYTES + 16 * 1024 : 16 * 1024;
    const elsewhere = () => signedOutPage(context, "That form came from somewhere else.", 403);
    if (origin !== null && origin !== new URL(request.url).origin) return elsewhere();
    // The bytes that arrive are counted, and reading stops past the limit, since a Content-Length can be missing or wrong.
    let bytes: Uint8Array;
    try {
      bytes = await readBytes(request, limit);
    } catch (error) {
      if (error instanceof HttpError && error.status === 413) return elsewhere();
      throw error;
    }
    const type = request.headers.get("content-type");
    const form = await new Response(bytes, { headers: type ? { "content-type": type } : {} }).formData();
    if (form.get("csrf") !== csrf) return signedOutPage(context, "That form has expired. Go back, reload, and try again.", 403);
    if (path === "/admin/logout") {
      if (operator) return notFoundPage(context, viewer, csrf);
      await context.db.prepare("DELETE FROM admin_sessions WHERE token = ?").bind(signedIn.token).run();
      return htmlResponse(await layout(context, null, "", { title: "Signed out", here: "", body: "<p>Signed out.</p>" }), 200,
        { "set-cookie": cookie(request, "", 0) });
    }
    // A welcome-back link is shown once, on the page this form answers with: it's kept nowhere, and
    // never goes in an address.
    const linking = /^\/admin\/members\/(\d{1,16})\/welcome-back$/.exec(path);
    if (linking) {
      try {
        const made = await makeLink(context, viewer, Number(linking[1]), form.get("signOut") === "1");
        return htmlResponse(await layout(context, viewer, csrf, linkPage(context, csrf, Number(linking[1]), made, form.get("signOut") === "1")));
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        return redirect(`/admin/members?error=${problemMessage(error.code) ? error.code : "failed"}`);
      }
    }
    const page = path.startsWith("/admin/icon") ? "/admin/settings"
      : path.startsWith("/admin/posts") ? "/admin/reports" : path.split("/").slice(0, 3).join("/");
    try {
      const done = await act(context, viewer, path, form);
      if (!done) return notFoundPage(context, viewer, csrf);
      return redirect(`${done.back}${done.back.includes("?") ? "&" : "?"}message=${done.message}`);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      // Only a code goes in the link, and the page shows that code's own words, so no words come from a link.
      return redirect(`${page}?error=${problemMessage(error.code) ? error.code : "failed"}`);
    }
  }

  if (request.method !== "GET") throw new HttpError(405, "That route doesn't take that method.");
  // Requests went with Farcaster; a console's old link to them lands on Members.
  if (path === "/admin" || path === "/admin/" || path === "/admin/requests") return redirect("/admin/members");
  const params = new URL(request.url).searchParams;
  const pages: Record<string, () => Promise<Page>> = {
    "/admin/members": () => membersPage(context, viewer, csrf),
    "/admin/invites": () => invitesPage(context, csrf),
    "/admin/reports": () => reportsPage(context, csrf),
    "/admin/feedback": () => feedbackPage(context, csrf, params.get("show")),
    "/admin/errors": () => errorsPage(context, csrf),
    "/admin/usage": () => usagePage(context),
    "/admin/settings": () => settingsPage(context, csrf),
    "/admin/log": () => logPage(context),
  };
  const build = pages[path];
  if (!build) return notFoundPage(context, viewer, csrf);
  const error = params.get("error");
  const notice = { message: MESSAGES.get(params.get("message") ?? ""), error: error === "failed" ? FAILED : problemMessage(error ?? "") };
  const page = await build();
  const headers = page.script ? { "content-security-policy": `${ADMIN_CSP}; script-src 'sha256-${await hashOfScript(page.script)}'` } : undefined;
  return htmlResponse(await layout(context, viewer, csrf, page, notice), 200, headers);
}
