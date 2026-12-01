import { INVITE_CODE } from "../protocol/approvals.ts";
import { inviteLink } from "./admin.ts";
import type { Context } from "./env.ts";
import { decodePart, escape, hashOfScript } from "./http.ts";
import { iconLink, iconPath } from "./icon.ts";
import { PUBLIC_DOWNLOAD } from "./invite.ts";
import { lifetime } from "./lifetime.ts";
import { deadInvite, liveInvite } from "./members.ts";
import { settings } from "./store.ts";

/**
 * An invite's link, `/i/<code>`, as the app's Invite People shares it. Where the app knows this address
 * (universal links), the link opens the app and this page never shows. Anywhere else it does: get
 * Fatline, then open the invite in it, or copy the code into Add Network. Loading it spends nothing,
 * since link previews and link checkers load it too; joining does. A code that can't let anyone in gets
 * a page with nothing of the network's on it. design/network-invites-plan.md.
 */

/** Fatline's public TestFlight link, where iPhones go without IPHONE_DOWNLOAD_URL. */
export const PUBLIC_IPHONE_DOWNLOAD = "https://testflight.apple.com/join/SnTSSbrE";
/** Where the page's fonts are, beside the invites. */
export const FONT_BASE = "/i/fonts";

// Copies the code, and says so for two seconds. On a phone, Download also copies the invite's link, so
// Add Network can offer Paste after the install: the copy happens at once, before TestFlight opens, so
// leaving the page can't cut it short. Its hash goes in the page's CSP.
const SCRIPT = `const download = document.querySelector(".download[data-copy]");
if (download) {
  download.addEventListener("click", () => {
    const value = download.dataset.copy;
    const field = document.createElement("textarea");
    field.value = value;
    field.setAttribute("readonly", "");
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.append(field);
    field.select();
    field.setSelectionRange(0, value.length);
    let copied = false;
    try { copied = document.execCommand("copy"); } catch {}
    field.remove();
    if (!copied) navigator.clipboard?.writeText(value).catch(() => {});
  });
}
const button = document.querySelector(".copy");
let timer;
button.addEventListener("click", async () => {
  const value = button.dataset.copy;
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const field = document.createElement("textarea");
    field.value = value;
    field.style.position = "fixed";
    field.style.opacity = "0";
    document.body.append(field);
    field.select();
    document.execCommand("copy");
    field.remove();
  }
  button.textContent = "Copied";
  clearTimeout(timer);
  timer = setTimeout(() => { button.textContent = button.dataset.label; }, 2000);
});`;

/** The app's colors, as on fatline.tech and the admin's invite page. */
const STYLE = `@font-face { font-family: Inter; src: url("${FONT_BASE}/Inter-Regular.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: Inter; src: url("${FONT_BASE}/Inter-SemiBold.woff2") format("woff2"); font-weight: 600; font-display: swap; }
:root { color-scheme: light dark; --paper: #FDFBF7; --ink: #0A2F1D; --secondary: #54635A; --action: #0A2F1D; --action-ink: #FDFBF7; --quiet: #ECEFE8;
  --line: rgba(10, 47, 29, 0.24); }
@media (prefers-color-scheme: dark) {
  :root { --paper: #121B16; --ink: #F0F1E9; --secondary: #AAB8AF; --action: #C0D8C7; --action-ink: #0A2F1D; --quiet: #25342B;
    --line: rgba(240, 241, 233, 0.24); }
}
* { box-sizing: border-box; margin: 0; }
body { min-height: 100vh; min-height: 100svh; display: flex; align-items: center; justify-content: center; padding: 48px 16px;
  background: var(--paper); color: var(--ink); font: 400 16px/22px Inter, -apple-system, BlinkMacSystemFont, sans-serif; -webkit-font-smoothing: antialiased; }
main { width: 100%; max-width: 432px; display: flex; flex-direction: column; align-items: center; text-align: center; }
.mark { width: 128px; height: 128px; border-radius: 32px; background: var(--action); color: var(--action-ink);
  display: flex; align-items: center; justify-content: center; font-size: 64px; font-weight: 600; line-height: 1; }
img.mark { display: block; object-fit: cover; background: none; }
.app { width: 76px; height: 76px; border-radius: 19px; overflow: hidden; display: block; }
h1 { margin-top: 16px; font-size: 34px; font-weight: 600; line-height: 40px; letter-spacing: -0.8px; }
h1.small { font-size: 24px; line-height: 30px; letter-spacing: -0.4px; }
.lead { margin-top: 8px; color: var(--secondary); }
ol { list-style: none; margin-top: 32px; padding: 0; width: 100%; display: flex; flex-direction: column; gap: 16px; text-align: left; }
/* Each step is a quiet card. Its corners are no rounder than its padding, so the capsules inside sit right. */
li { display: flex; gap: 16px; padding: 16px; border: 1px solid var(--quiet); border-radius: 16px; }
.number { flex: none; width: 24px; height: 24px; border-radius: 12px; background: var(--quiet);
  display: flex; align-items: center; justify-content: center; font-size: 13px; line-height: 18px; font-weight: 600; }
.step { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.step > p:first-child { line-height: 24px; }
.note { font-size: 13px; line-height: 18px; color: var(--secondary); text-align: center; }
.note a { color: var(--ink); font-weight: 600; }
.button { display: flex; align-items: center; justify-content: center; gap: 8px; height: 44px; padding: 0 16px; border-radius: 22px;
  background: var(--action); color: var(--action-ink); font: 600 16px/22px Inter, -apple-system, BlinkMacSystemFont, sans-serif; text-decoration: none; }
.button span { font-weight: 400; opacity: 0.72; }
.copy { border: 1px solid var(--line); background: transparent; color: var(--ink); cursor: pointer; }
.footnote { margin-top: 24px; font-size: 13px; line-height: 18px; color: var(--secondary); }
:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }`;

/** Fatline's own mark, for a page that shows nothing of the network's. */
const APP_MARK = `<svg class="app" viewBox="0 0 128 128" aria-hidden="true"><path fill="#0A2F1D" d="M0 0h128v128H0z"/>
<path fill="#FDFBF7" d="M30 96V59a34 34 0 0 1 68 0v37H30Z"/><path fill="#17462F" d="M39 87h50V59a25 25 0 0 0-50 0v28Z"/>
<circle fill="#D4AF37" cx="69" cy="53" r="6"/><path fill="#759581" d="M39 78.5c15-8.5 34-10.5 50-4.5v13H39Z"/></svg>`;

/** GET /i/<code>. `escaped` is the code as it is in the path. */
export async function invitePage(context: Context, request: Request, escaped: string): Promise<Response> {
  const code = decodePart(escaped);
  const known = code !== null && INVITE_CODE.test(code);
  const row = known ? await liveInvite(context, code) : null;
  if (!row || !known) return deadPage(context, known ? code : null);

  const { name } = await settings(context);
  const host = context.host;
  const icon = await iconPath(context);
  const shared = await iconLink(context);
  const letter = Array.from(name.trim())[0]?.toUpperCase() ?? "";
  const phone = /iPhone|iPad|iPod|Android/.test(request.headers.get("user-agent") ?? "");
  const iphone = context.env.IPHONE_DOWNLOAD_URL?.trim() || PUBLIC_IPHONE_DOWNLOAD;
  const testFlight = /^https:\/\/testflight\.apple\.com\//.test(iphone);
  // Names what the network is, so "Private network" in the app's Get started reads as this one.
  const who = row.invited_by
    ? `${row.invited_by} invited ${row.for_username ? `@${row.for_username}` : "you"} to`
    : row.for_username ? `For @${row.for_username}:` : "";
  const lead = who ? `${who} a private network on Fatline.` : "A private network on Fatline.";
  const open = `fatline://join?network=${encodeURIComponent(host)}&invite=${encodeURIComponent(code)}`;
  const typed = `${code}@${host}`;
  const link = inviteLink(context, code);
  const download = phone
    ? `<a class="button download" href="${escape(iphone)}" data-copy="${escape(link)}">Download for iOS${testFlight ? " <span>TestFlight</span>" : ""}</a>
<p class="note">iOS 27 or later. Download also copies your invite link.</p>`
    : `<a class="button" href="${escape(PUBLIC_DOWNLOAD)}">Download for macOS</a>
<p class="note">macOS 27 or later. Also on <a href="${escape(iphone)}">iPhone</a>.</p>`;
  const left = lifetime(row.uses_left, row.expires);

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${escape(name)}</title>
<meta property="og:title" content="${escape(`Join ${name} on Fatline`)}">
${shared ? `<meta property="og:image" content="${escape(shared)}">` : ""}
<style>${STYLE}</style></head>
<body><main>
${icon ? `<img class="mark" src="${escape(icon)}" width="128" height="128" alt="">` : `<div class="mark" aria-hidden="true">${escape(letter)}</div>`}
<h1>${escape(name)}</h1>
<p class="lead">${escape(lead)}</p>
<ol>
<li><span class="number" aria-hidden="true">1</span><div class="step">
<p>Get Fatline, then come back to this page.</p>
${download}
</div></li>
<li><span class="number" aria-hidden="true">2</span><div class="step">
<p>Open your invite.</p>
<a class="button" href="${escape(open)}">Open in Fatline</a>
<button class="button copy" type="button" data-copy="${escape(typed)}" data-label="Copy Code for Add Network">Copy Code for Add Network</button>
</div></li>
</ol>
${left ? `<p class="footnote">${escape(left)}</p>` : ""}
</main>
<script>${SCRIPT}</script>
</body></html>`;
  return page(html, 200, true);
}

/** The page for a code that can't let anyone in: used, expired, revoked, or never made. Nothing of the network's. */
async function deadPage(context: Context, code: string | null): Promise<Response> {
  const why = code === null ? null : (await deadInvite(context, code)).code;
  let heading = "This invite isn’t valid";
  let words = "Check the link, or ask whoever sent it for a new one.";
  if (why === "invite-used") {
    heading = "This invite was used";
    words = "Invites work once. Ask whoever sent it for a new one.";
  } else if (why === "invite-expired") {
    heading = "This invite expired";
    words = "Ask whoever sent it for a new one.";
  }
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Fatline</title>
<style>${STYLE}</style></head>
<body><main>
${APP_MARK}
<h1 class="small">${heading}</h1>
<p class="lead">${words}</p>
</main></body></html>`;
  return page(html, 404, false);
}

async function page(html: string, status: number, script: boolean): Promise<Response> {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; script-src ${
        script ? `'sha256-${await hashOfScript(SCRIPT)}'` : "'none'"
      }; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      // The code is in the address, so links out of the page don't say where they came from.
      "referrer-policy": "no-referrer",
      "x-robots-tag": "noindex",
      "x-content-type-options": "nosniff",
    },
  });
}
