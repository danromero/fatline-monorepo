import { INVITE_CODE } from "../protocol/approvals.ts";
import { deletionStatements, removalStatements, signOutStatements } from "./deletion.ts";
import type { Context, Viewer } from "./env.ts";
import { badRequest, booleanField, choiceField, field, HttpError, json, noContent, problem, readJSON, TEXT, textField } from "./http.ts";
import { networkOrigin } from "../protocol/approvals.ts";
import { collect } from "./media.ts";
import { logStatement, memberRow, SCREENSHOTS, setSetting, settings } from "./store.ts";

/**
 * What the admin can do, as JSON. The admin pages in Phase 3 use the same operations. Every change
 * is written to the admin log.
 */

/** A code the admin types is at least this long, so it can't be guessed in a few tries. Made-up codes are 10. */
const MIN_CHOSEN_CODE = 8;

function fidFrom(text: string) {
  const fid = Number(text);
  if (!Number.isSafeInteger(fid) || fid < 1) throw problem("no-person");
  return fid;
}

export function requireAdmin(viewer: Viewer) {
  if (viewer.role !== "admin") throw new HttpError(403, "Only the admin can do that.");
}

/** POST /admin/members/{fid}/remove. Removing someone also blocks them until the admin unblocks them. */
export async function remove(context: Context, viewer: Viewer, fidText: string) {
  const fid = fidFrom(fidText);
  if (fid === viewer.fid || fid === context.adminFid) throw problem("not-the-admin");
  const member = await memberRow(context, fid);
  if (!member) throw problem("no-member");
  await context.db.batch([
    ...removalStatements(context, fid, { block: true, by: viewer.fid, username: member.username }),
    logStatement(context, viewer.fid, "removed", { fid, username: member.username }),
  ]);
  await collect(context, fid);
  return noContent();
}

/**
 * POST /admin/members/{fid}/sign-out. Signs someone out on every device, for a lost or stolen one.
 * Their posts stay and they aren't blocked: a welcome-back link from the admin lets them in again.
 */
export async function signOut(context: Context, viewer: Viewer, fidText: string) {
  const fid = fidFrom(fidText);
  const member = await memberRow(context, fid);
  if (!member) throw problem("no-member");
  // The admin has no phrase to come back with, and nobody else can make them a link: signing themselves
  // out is done with one in hand (welcomeback.ts, `signOut`).
  if (fid === context.adminFid) {
    throw problem("admin-needs-link");
  }
  await context.db.batch([
    ...signOutStatements(context, fid),
    logStatement(context, viewer.fid, "signed out", { fid, username: member.username }),
  ]);
  return noContent();
}

/**
 * The admin pages' Delete All Posts: every post and reply, with their likes, mentions, and reports, and
 * by triggers their pictures and links. Members, invites, and settings stay. `confirm` has to be the
 * network's name. Each hash is kept in removed, so the same signed bytes can't put a post back while
 * its time is still accepted. Answers how many posts and replies went.
 */
export async function deleteAllPosts(context: Context, viewer: Viewer, confirm: string) {
  const { name } = await settings(context);
  if (confirm.trim().toLowerCase() !== name.trim().toLowerCase()) throw problem("confirm-name");
  const db = context.db;
  const count = (await db.prepare("SELECT COUNT(*) AS n FROM posts WHERE deleted IS NULL").first<{ n: number }>())?.n ?? 0;
  await db.batch([
    db.prepare("INSERT INTO removed (hash, fid, removed) SELECT hash, fid, ? FROM posts WHERE deleted IS NULL ON CONFLICT (hash) DO NOTHING").bind(context.now),
    db.prepare("DELETE FROM likes"),
    db.prepare("DELETE FROM mentions"),
    db.prepare("DELETE FROM quotes"),
    db.prepare("DELETE FROM reports"),
    db.prepare("DELETE FROM posts"),
    logStatement(context, viewer.fid, "deleted every post", { posts: count }),
  ]);
  // The pictures nothing uses now, 200 at a time; the hourly job takes the rest.
  await collect(context);
  return count;
}

/** POST /admin/posts/{hash}/delete. Deletes one post or reply, as its author deleting it would: a post with replies leaves a placeholder. */
export async function deletePost(context: Context, viewer: Viewer, hashText: string) {
  const hash = hashText.toLowerCase();
  const row = await context.db.prepare("SELECT fid, deleted FROM posts WHERE hash = ?").bind(hash).first<{ fid: number; deleted: number | null }>();
  if (!row || row.deleted !== null) throw problem("no-post");
  await context.db.batch([
    ...deletionStatements(context, "hash = ?", [hash]),
    logStatement(context, viewer.fid, "deleted a post by", { fid: row.fid, post: hash }),
  ]);
  await collect(context);
  return noContent();
}

/** GET /admin/blocks. */
export async function blocks(context: Context) {
  const rows = await context.db.prepare("SELECT fid, username, blocked FROM blocks ORDER BY blocked DESC").all();
  return json({ blocks: rows.results });
}

/** DELETE /admin/blocks/{fid}. An invite lets them in again. */
export async function unblock(context: Context, viewer: Viewer, fidText: string) {
  const fid = fidFrom(fidText);
  await context.db.batch([
    context.db.prepare("DELETE FROM blocks WHERE fid = ?").bind(fid),
    logStatement(context, viewer.fid, "unblocked", { fid }),
  ]);
  return noContent();
}

export interface InviteRow {
  code: string;
  uses_left: number | null;
  expires: number | null;
  created: number;
  used: number;
  revoked: number | null;
  /** Who it's for, as a name only the admin sees. */
  note: string | null;
  /**
   * The only Farcaster account it let in, and its username when the invite was made, for one made before
   * the network left Farcaster. Such an invite opens nothing now (accounts.ts).
   */
  for_fid: number | null;
  for_username: string | null;
  /** Whoever used it last. */
  used_by: number | null;
  /** Their username, from the members, when they're still one. */
  used_by_username?: string | null;
}

/** Every invite, newest first, with who used each one last. */
export const INVITES_SQL = `SELECT i.*, m.username AS used_by_username FROM invites i LEFT JOIN members m ON m.fid = i.used_by
  ORDER BY i.created DESC`;

/** An invite's link: it opens the app where the app knows this address, and the invite page anywhere else. */
export const inviteLink = (context: Context, code: string) => `${networkOrigin(context.host)}/i/${encodeURIComponent(code)}`;

const inviteJSON = (context: Context, row: InviteRow) => ({
  code: row.code, usesLeft: row.uses_left, expires: row.expires, created: row.created, used: row.used, revoked: row.revoked,
  note: row.note, forFid: row.for_fid, forUsername: row.for_username, usedBy: row.used_by, usedByUsername: row.used_by_username ?? null,
  link: inviteLink(context, row.code),
});

/** GET /admin/invites. */
export async function invites(context: Context) {
  const rows = await context.db.prepare(INVITES_SQL).all<InviteRow>();
  return json({ invites: rows.results.map((row) => inviteJSON(context, row)) });
}

/** A code that's easy to read aloud: no 0, O, 1, I, or L. */
function newCode() {
  const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (byte) => alphabet[byte % alphabet.length]).join("");
}

/**
 * POST /admin/invites: `{ code?, uses?, expires?, note? }`. One use and no expiry unless given.
 * `uses: null` is unlimited. `note` says who it's for, for the admin's eyes. `for`, which locked an
 * invite to one Farcaster account, is refused: an invite is for whoever has it.
 */
export async function createInvite(context: Context, viewer: Viewer, request: Request) {
  const body = await readJSON(request);
  const code = field.optionalString(body, "code", 128);
  const uses = body.uses === null ? null : body.uses === undefined ? 1 : field.integer(body, "uses");
  const expires = body.expires === undefined || body.expires === null ? null : field.integer(body, "expires");
  const note = field.text(body, "note", TEXT.inviteNote);
  if (field.optionalString(body, "for", 64)?.trim()) throw problem("invite-for-gone");
  return json(inviteJSON(context, await makeInvite(context, viewer, { code, uses, expires, note })), 201);
}

/** Makes an invite code. The admin pages and the JSON route both use this. */
export async function makeInvite(
  context: Context, viewer: Viewer, options: { code?: string; uses: number | null; expires: number | null; note?: string },
) {
  const chosen = options.code?.trim();
  const code = chosen || newCode();
  const { uses, expires } = options;
  if (!INVITE_CODE.test(code) || (chosen && chosen.length < MIN_CHOSEN_CODE)) throw badRequest("A code is 8 to 128 characters from A-Z a-z 0-9 - . _ ~");
  if (uses !== null && uses < 1) throw badRequest("uses should be at least 1, or null for unlimited.");
  if (expires !== null && expires <= context.now) throw badRequest("expires should be in the future.");
  const note = options.note?.trim() || null;
  const added = await context.db
    .prepare(`INSERT INTO invites (code, uses_left, expires, created, created_by, note) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (code) DO NOTHING`)
    .bind(code, uses, expires, context.now, viewer.fid, note)
    .run();
  if (added.meta.changes === 0) throw problem("code-exists");
  await logStatement(context, viewer.fid, "made invite code", { code, uses, expires }).run();
  return (await context.db.prepare("SELECT * FROM invites WHERE code = ?").bind(code).first<InviteRow>())!;
}

/** DELETE /admin/invites/{code}. */
export async function revokeInvite(context: Context, viewer: Viewer, code: string) {
  const changed = await context.db.prepare("UPDATE invites SET revoked = ? WHERE code = ? AND revoked IS NULL").bind(context.now, code).run();
  if (changed.meta.changes === 0) throw problem("no-code");
  await logStatement(context, viewer.fid, "revoked invite code", { code }).run();
  return noContent();
}

/** GET /admin/settings. */
export async function getSettings(context: Context) {
  return json(await settings(context));
}

/**
 * PATCH /admin/settings: `{ name?, retention?, feedback?, screenshots?, passkeyNudge? }`. `admitFollows`
 * and `leavesFarcaster`, from before the network left Farcaster, are ignored.
 */
export async function updateSettings(context: Context, viewer: Viewer, request: Request) {
  const body = await readJSON(request);
  await changeSettings(context, viewer, { name: body.name, retention: body.retention, feedback: body.feedback, screenshots: body.screenshots, passkeyNudge: body.passkeyNudge });
  return json(await settings(context));
}

/** Changes the network's name, retention, feedback, screenshots, or the passkey prompt. The admin pages and the JSON route both use this. */
export async function changeSettings(context: Context, viewer: Viewer, change: { name?: unknown; retention?: unknown; feedback?: unknown; screenshots?: unknown; passkeyNudge?: unknown }) {
  const name = textField(change.name, "name", TEXT.networkName)?.trim();
  const retention = choiceField(change.retention, "retention", ["14 days", "30 days", "forever"] as const);
  const feedback = booleanField(change.feedback, "feedback");
  const screenshots = choiceField(change.screenshots, "screenshots", SCREENSHOTS);
  // Turning it on stamps the time, which apps show the prompt once for; saving it on again keeps that
  // time, so nobody is asked twice for one turning-on.
  const passkeyNudge = booleanField(change.passkeyNudge, "passkeyNudge");
  const nudged = passkeyNudge === undefined ? undefined : (await settings(context)).passkeyNudge;
  const statements = [];
  if (passkeyNudge === true && nudged === null) statements.push(setSetting(context, "passkey_nudge", String(context.now)));
  if (passkeyNudge === false && nudged !== null) statements.push(setSetting(context, "passkey_nudge", "off"));
  if (name !== undefined) statements.push(setSetting(context, "name", name));
  if (retention !== undefined) statements.push(setSetting(context, "retention", retention));
  if (feedback !== undefined) statements.push(setSetting(context, "feedback", feedback ? "on" : "off"));
  if (screenshots !== undefined) statements.push(setSetting(context, "screenshots", screenshots));
  if (statements.length) await context.db.batch([...statements, logStatement(context, viewer.fid, "changed settings", { name, retention, feedback, screenshots, passkeyNudge })]);
}

/** GET /admin/reports. */
export async function reports(context: Context) {
  const rows = await context.db
    .prepare(`SELECT r.id, r.post, r.post_fid AS postFid, r.fid, r.note, r.created, r.resolved,
      EXISTS (SELECT 1 FROM posts p WHERE p.hash = r.post AND p.deleted IS NULL) AS here
      FROM reports r ORDER BY r.created DESC LIMIT 500`)
    .all<Record<string, unknown>>();
  return json({ reports: rows.results.map((row) => ({ ...row, here: row.here === 1 })) });
}

/** POST /admin/reports/{id}/resolve. */
export async function resolveReport(context: Context, viewer: Viewer, idText: string) {
  const id = Number(idText);
  const changed = await context.db.prepare("UPDATE reports SET resolved = ? WHERE id = ? AND resolved IS NULL").bind(context.now, id).run();
  if (changed.meta.changes === 0) throw problem("no-report");
  await logStatement(context, viewer.fid, "resolved report", { id }).run();
  return noContent();
}

/** GET /admin/log. */
export async function log(context: Context) {
  const rows = await context.db.prepare("SELECT id, time, admin, action, detail FROM admin_log ORDER BY id DESC LIMIT 500")
    .all<{ id: number; time: number; admin: number | null; action: string; detail: string }>();
  return json({ entries: rows.results.map((row) => ({ ...row, detail: JSON.parse(row.detail) })) });
}

