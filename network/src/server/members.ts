import { INVITE_CODE } from "../protocol/approvals.ts";
import { MAX_PICTURES } from "../protocol/text.ts";
import { checkDaily, countDaily } from "./daily.ts";
import { removalStatements } from "./deletion.ts";
import { adminURL, isAdminCode, lobbyOn, storiesOn, webOn } from "./env.ts";
import { nameTicket } from "./usernames.ts";
import type { Context, Viewer } from "./env.ts";
import { badRequest, decodePart, field, HttpError, json, noContent, notFound, problem, readJSON, sha256Hex, TEXT } from "./http.ts";
import { iconLink } from "./icon.ts";
import { collect, mediaLinks, ownAvatar } from "./media.ts";
import { notifyReport } from "./push.ts";
import { cachedRead, notModified } from "./posts.ts";
import { GOOD_CODE } from "./join.ts";
import { invalidateUsernames, memberJSON, memberRow, primeSettings, settings, versionTagInfo } from "./store.ts";
import type { MemberRow } from "./store.ts";


/** A good code's invite, as the invite page and `GET /invites/{code}` show it, or null. */
export async function liveInvite(context: Context, code: string) {
  return context.db
    .prepare(`SELECT i.uses_left, i.expires, i.for_fid, i.for_username, m.username AS invited_by
      FROM invites i LEFT JOIN members m ON m.fid = i.created_by
      WHERE i.code IN (SELECT code FROM invites WHERE ${GOOD_CODE})`)
    .bind(code, context.now)
    .first<{ uses_left: number | null; expires: number | null; for_fid: number | null; for_username: string | null; invited_by: string | null }>();
}

/**
 * What an invite's answer adds when the invite can open an account: `accounts`, so the app asks for a
 * username and not a recovery phrase, and a `ticket` for asking which names are free (usernames.ts). An
 * invite made for one Farcaster account, before the network left Farcaster, opens nothing.
 */
async function opensAccounts(context: Context, open: boolean): Promise<{ accounts?: true; ticket?: string }> {
  return open ? { accounts: true, ticket: await nameTicket(context) } : {};
}

/** Why a code can't let anyone in, as the app words it: used, expired, or not a code at all (revoked ones too). */
export async function deadInvite(context: Context, code: string) {
  const row = await context.db.prepare("SELECT uses_left, expires, revoked FROM invites WHERE code = ?").bind(code)
    .first<{ uses_left: number | null; expires: number | null; revoked: number | null }>();
  if (row && row.revoked === null && row.uses_left === 0) return problem("invite-used");
  if (row && row.revoked === null && row.expires !== null && row.expires <= context.now) return problem("invite-expired");
  return notFound("That invite code isn't valid.");
}

/**
 * GET /invites/{code}: what a valid code opens, before joining: the network's name and picture, who
 * made the code, and whom it's for, so the app can say it isn't yours before sending anything about
 * you. `escaped` is the code as it is in the path.
 */
export async function invite(context: Context, escaped: string) {
  const code = decodePart(escaped);
  if (code === null || !INVITE_CODE.test(code)) throw notFound("That invite code isn't valid.");
  // The admin code, until someone joins with it: an invite from nobody yet, for anyone.
  if (isAdminCode(context, code)) {
    return json({
      name: (await settings(context)).name, icon: await iconLink(context), invitedBy: null, forFid: null, forUsername: null, expires: null,
      ...(await opensAccounts(context, true)),
    });
  }
  const row = await liveInvite(context, code);
  if (!row) throw await deadInvite(context, code);
  return json({
    name: (await settings(context)).name, icon: await iconLink(context), invitedBy: row.invited_by,
    forFid: row.for_fid, forUsername: row.for_username, expires: row.expires,
    ...(await opensAccounts(context, row.for_fid === null)),
  });
}

const NO_LINKS = { link: () => "", path: () => "" };

/** GET /network. */
export async function network(context: Context, viewer: Viewer, request?: Request) {
  const checkPasskeys = !viewer.browser;
  const batchResults = await context.db.batch([
    context.db.prepare("SELECT key, value FROM settings"),
    context.db.prepare("SELECT * FROM members WHERE fid = ?").bind(viewer.fid),
    ...(checkPasskeys ? [context.db.prepare("SELECT 1 FROM passkeys WHERE fid = ? LIMIT 1").bind(viewer.fid)] : []),
  ]);
  primeSettings(context, batchResults[0]!.results as { key: string; value: string }[]);
  const current = await settings(context);
  const you = (batchResults[1]!.results as MemberRow[])[0]!;
  const hasPasskey = checkPasskeys && batchResults[2]!.results.length > 0;
  const manage = adminURL(context.env);
  const [icon, links] = await Promise.all([
    iconLink(context),
    you.avatar_media || you.farcaster_media ? mediaLinks(context) : Promise.resolve(NO_LINKS),
  ]);
  const body = {
    // A network deployed without a bucket takes no pictures until it has one.
    name: current.name, icon, retention: current.retention, maxPictures: context.env.MEDIA ? MAX_PICTURES : 0, feedback: current.feedback,
    screenshots: current.screenshots,
    // Only a network that takes stories says so; apps show them only then.
    ...(storiesOn(context.env) ? { stories: true } : {}),
    // The Lobby, where it's open; the iPhone shows it only with Labs' Lobby on.
    ...(lobbyOn(context.env) ? { lobby: true } : {}),
    ...(lobbyOn(context.env) && context.env.LOBBY_HUB ? { lobbyLive: true } : {}),
    ...(webOn(context.env) ? { web: true } : {}),
    // Only the admin is told, by account and not by session: a browser's session is a member's, and this is a link, not a way in.
    ...(manage && viewer.fid === context.adminFid ? { manage } : {}),
    // `passkeyNudge`: when the admin turned the passkey prompt on, for a member with no passkey, on a device that could make one.
    ...(current.passkeyNudge !== null && checkPasskeys && !hasPasskey ? { passkeyNudge: current.passkeyNudge } : {}),
    // When the network left Farcaster (leaving.ts): apps take its word for every member's keys from then.
    ...(current.leftFarcaster !== null ? { leftFarcaster: current.leftFarcaster } : {}),
    you: memberJSON(context, you, false, links),
  };
  const text = JSON.stringify(body);
  const tag = `"${(await sha256Hex(text)).slice(0, 32)}"`;
  if (request?.headers.get("if-none-match") === tag) return notModified(tag);
  return new Response(text, {
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", etag: tag },
  });
}

/** GET /members. */
export async function members(context: Context, viewer: Viewer, request?: Request) {
  const { tag, mutes } = await versionTagInfo(context, viewer.fid, `members/${context.adminFid ?? ""}`, { scope: "people" });
  if (request?.headers.get("if-none-match") === tag) return notModified(tag);
  return cachedRead(context, tag, async () => {
    const rows = await context.db.prepare("SELECT * FROM members ORDER BY joined, fid").all<MemberRow>();
    const muted = new Set(mutes ? mutes.split(",").map(Number) : []);
    const links = rows.results.some((row) => row.avatar_media || row.farcaster_media) ? await mediaLinks(context) : NO_LINKS;
    return { members: rows.results.map((row) => memberJSON(context, row, muted.has(row.fid), links)) };
  });
}

/**
 * GET /keys/{key}: how a network key that signed a post here was approved, so an app can check the post
 * back to a device the network let in: the device key's approval of the network key, and the network's
 * word on the device key, with how it came in. Kept for a key once it signs a post, past its being
 * revoked or dropped, while its author is a member.
 */
export async function keyApproval(context: Context, key: string) {
  const row = await context.db
    .prepare(`SELECT a.fid, a.key, a.issued, a.signature, a.device_key, d.issued_at, d.signature AS device_signature, d.how
      FROM key_approvals a JOIN device_keys d ON d.key = a.device_key AND d.fid = a.fid WHERE a.key = ?`)
    .bind(key)
    .first<{ fid: number; key: string; issued: number; signature: string; device_key: string; issued_at: number; device_signature: string; how: string }>();
  if (!row) throw problem("no-key");
  return json({
    fid: row.fid, key: row.key, issued: row.issued, signature: row.signature,
    deviceKey: row.device_key, deviceApproval: { issuedAt: row.issued_at, signature: row.device_signature },
    // How the network took the device key: "invite", "passkey", "admin" (a welcome-back link), or
    // "custody", a custody address's approval from before the network left Farcaster, which apps no
    // longer check against Optimism.
    how: row.how,
  });
}

/** PATCH /me. */
export async function updateProfile(context: Context, viewer: Viewer, request: Request) {
  const body = await readJSON(request);
  const displayName = field.text(body, "displayName", TEXT.displayName);
  const bio = field.text(body, "bio", TEXT.bio);
  const avatar = field.optionalString(body, "avatar", 100);
  // Their Farcaster picture, which the app uploaded itself, so the server needn't fetch it.
  const farcasterPicture = field.optionalString(body, "farcasterPicture", 100);
  if (avatar !== undefined && avatar !== "farcaster" && !(await ownAvatar(context, viewer.fid, avatar))) throw badRequest("That image isn't on this network.");
  if (farcasterPicture !== undefined && !(await ownAvatar(context, viewer.fid, farcasterPicture))) throw badRequest("That image isn't on this network.");

  const before = await memberRow(context, viewer.fid);
  const statements = [];
  if (displayName !== undefined) statements.push(context.db.prepare("UPDATE members SET display_name = ? WHERE fid = ?").bind(displayName.trim(), viewer.fid));
  if (bio !== undefined) statements.push(context.db.prepare("UPDATE members SET bio = ? WHERE fid = ?").bind(bio.trim(), viewer.fid));
  if (avatar === "farcaster") statements.push(context.db.prepare("UPDATE members SET avatar_media = NULL WHERE fid = ?").bind(viewer.fid));
  if (avatar !== undefined && avatar !== "farcaster") {
    statements.push(context.db.prepare("UPDATE members SET avatar_media = ? WHERE fid = ?").bind(avatar, viewer.fid));
  }
  if (farcasterPicture !== undefined) statements.push(context.db.prepare("UPDATE members SET farcaster_media = ? WHERE fid = ?").bind(farcasterPicture, viewer.fid));
  if (statements.length) await context.db.batch(statements);
  // A picture that was replaced goes.
  if ((avatar !== undefined && before?.avatar_media) || (farcasterPicture !== undefined && before?.farcaster_media)) await collect(context);
  return json(memberJSON(context, (await memberRow(context, viewer.fid))!, false, await mediaLinks(context)));
}

function memberFid(text: string) {
  const fid = Number(text);
  if (!Number.isSafeInteger(fid) || fid < 1) throw problem("no-member");
  return fid;
}

/** PUT /mutes/{fid}. */
export async function mute(context: Context, viewer: Viewer, fidText: string) {
  const fid = memberFid(fidText);
  if (fid === viewer.fid) throw badRequest("You can't mute yourself.");
  if (!(await memberRow(context, fid))) throw problem("no-member");
  await context.db.prepare("INSERT INTO mutes (fid, muted) VALUES (?, ?) ON CONFLICT DO NOTHING").bind(viewer.fid, fid).run();
  return noContent();
}

/** DELETE /mutes/{fid}. */
export async function unmute(context: Context, viewer: Viewer, fidText: string) {
  await context.db.prepare("DELETE FROM mutes WHERE fid = ? AND muted = ?").bind(viewer.fid, memberFid(fidText)).run();
  return noContent();
}

/** POST /reports. */
export async function report(context: Context, viewer: Viewer, request: Request) {
  const body = await readJSON(request);
  const post = field.hex(body, "post", 20);
  const note = field.text(body, "note", TEXT.note) ?? "";
  await checkDaily(context, viewer.fid, "reports", "That's 20 reports today. The admin will see the ones you sent.");
  const row = await context.db.prepare("SELECT fid, parent, root FROM posts WHERE hash = ? AND deleted IS NULL").bind(post)
    .first<{ fid: number; parent: string | null; root: string | null }>();
  if (!row) throw notFound("That post isn't here.");
  await context.db.batch([
    context.db.prepare("INSERT INTO reports (post, post_fid, fid, note, created) VALUES (?, ?, ?, ?, ?)").bind(post, row.fid, viewer.fid, note.trim(), context.now),
    countDaily(context, viewer.fid, "reports"),
  ]);
  notifyReport(context, { fid: viewer.fid, post, thread: row.root ?? row.parent ?? post, note: note.trim() });
  return noContent();
}

/** POST /leave. Everything of yours goes, as when the admin removes someone, but an invite lets you in again. */
export async function leave(context: Context, viewer: Viewer) {
  if (viewer.fid === context.adminFid) throw new HttpError(403, "The person who runs this network can't leave it.");
  const row = await memberRow(context, viewer.fid);
  await context.db.batch(removalStatements(context, viewer.fid, { block: false, by: null, username: row?.username ?? null }));
  invalidateUsernames(context);
  await collect(context, viewer.fid);
  return noContent();
}
