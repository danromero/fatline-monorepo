import { FIRST_MEMBER_NUMBER, INVITE_CODE } from "../protocol/approvals.ts";
import { fromHex } from "../protocol/protobuf.ts";
import { usernameKey, usernameProblem } from "../protocol/usernames.ts";
import { accountSignatureIsValid } from "../protocol/verify.ts";
import { isAdminCode } from "./env.ts";
import type { Context } from "./env.ts";
import { badRequest, field, HttpError, json, notFound, problem, readJSON, refused } from "./http.ts";
import { GOOD_CODE } from "./join.ts";
import { deadInvite } from "./members.ts";
import { notifyJoined } from "./push.ts";
import { logStatement } from "./store.ts";

/**
 * Accounts a network keeps itself, with no Farcaster behind them (design/relaunch-plan.md, A1). An
 * account is a username and a device key. Opening one takes a good invite: the device signs for the
 * name with a key it just made, and the invite is what the network trusts that key on. From there the
 * device approves a network key and signs in as any member's does (join.ts).
 */

/** How far a device's clock may be from the server's when it opens an account. */
const ACCOUNT_WINDOW = 10 * 60;

/** The number this batch took: `next_member` is bumped first, so one less than it is nobody else's. */
const NUMBER = "(SELECT CAST(value AS INTEGER) - 1 FROM settings WHERE key = 'next_member')";
const NAME_FREE = "NOT EXISTS (SELECT 1 FROM members WHERE username = ?3 COLLATE NOCASE)";
const KEY_NEW = "NOT EXISTS (SELECT 1 FROM device_keys WHERE key = ?4)";
/** The member this batch made, if it made one. */
const MADE = `EXISTS (SELECT 1 FROM members WHERE fid = ${NUMBER} AND joined = ?2 AND username = ?3)`;
/** An invite that can open an account: good, and not one made for a Farcaster account. */
const OPEN_INVITE = `${GOOD_CODE} AND for_fid IS NULL`;

const USERNAME_WORDS: Record<NonNullable<ReturnType<typeof usernameProblem>> | "taken", string> = {
  empty: "Pick a username.",
  "too-long": "A username is at most 20 characters.",
  characters: "A username is letters, numbers and hyphens.",
  hyphen: "A username starts and ends with a letter or a number.",
  reserved: "That username isn't available.",
  taken: "That username is taken.",
};

/**
 * POST /accounts: `{ invite, username, deviceKey, issued, signature }`, the signature the device key's
 * over `accountText`. Answers `{ fid, username, role }`, 201, or 200 to the device that opened that
 * account already and asks again. The whole of it is one batch, so two requests at once for a name,
 * or for an invite's last use, make one account.
 */
export async function openAccount(context: Context, request: Request) {
  const body = await readJSON(request);
  const invite = field.optionalString(body, "invite", 128);
  if (invite === undefined || !INVITE_CODE.test(invite)) throw notFound("That invite code isn't valid.");
  const typed = field.optionalString(body, "username", 64);
  if (typed === undefined) throw badRequest("username should be text.");
  const deviceKey = field.hex(body, "deviceKey", 32);
  const issued = field.integer(body, "issued");
  const signature = field.hex(body, "signature", 64);

  const username = usernameKey(typed);
  const trouble = usernameProblem(username);
  if (trouble) throw new HttpError(400, USERNAME_WORDS[trouble], `username-${trouble}`);
  if (Math.abs(context.now - issued) > ACCOUNT_WINDOW) throw new HttpError(401, "Your device's clock is off. Check the time and try again.");
  if (!accountSignatureIsValid(context.host, username, fromHex(deviceKey)!, issued, signature)) {
    throw new HttpError(401, "That signature doesn't check out.");
  }

  const known = await context.db
    .prepare(`SELECT d.how, d.revoked, m.fid, m.username, m.role, EXISTS (SELECT 1 FROM blocks b WHERE b.fid = d.fid) AS blocked
      FROM device_keys d LEFT JOIN members m ON m.fid = d.fid WHERE d.key = ?`)
    .bind(deviceKey).first<{ how: string; revoked: number | null; fid: number | null; username: string | null; role: string | null; blocked: number }>();
  if (known) {
    // The same device asking again for the account it opened: the answer it may never have got. Its
    // signature shows it holds the key, so this tells nobody anything that isn't theirs.
    if (known.how === "invite" && known.revoked === null && known.fid !== null && known.username === username) {
      return json({ fid: known.fid, username: known.username, role: known.role });
    }
    // The admin removed whoever had this device, which blocks them until the admin says otherwise.
    if (known.blocked) throw refused();
    // A member's device already, or one that was signed out: it needs a new key for this network. One
    // whose account is gone starts again: its old row goes in the batch.
    if (known.how === "custody" || known.fid !== null) throw new HttpError(409, "This device needs a new key for this network.", "device-known");
  }

  // The admin code, until someone uses it: whoever opens an account with it runs the network.
  const claiming = isAdminCode(context, invite);
  if (!claiming) {
    const row = await context.db.prepare(`SELECT for_fid FROM invites WHERE ${GOOD_CODE}`).bind(invite, context.now).first<{ for_fid: number | null }>();
    if (!row) throw await deadInvite(context, invite);
    if (row.for_fid !== null) throw problem("invite-for-someone-else");
  }
  const db = context.db;
  const first = String(FIRST_MEMBER_NUMBER + 1);
  await db.batch([
    // What a device kept from an account that has since gone, and wasn't blocked.
    db.prepare(`DELETE FROM device_keys WHERE key = ?1 AND how != 'custody' AND NOT EXISTS (SELECT 1 FROM members WHERE fid = device_keys.fid)
      AND NOT EXISTS (SELECT 1 FROM blocks WHERE fid = device_keys.fid)`).bind(deviceKey),
    db.prepare(`INSERT INTO settings (key, value) VALUES ('next_member', ?1)
      ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT)`).bind(first),
    claiming
      ? db.prepare(`INSERT INTO members (fid, identity, username, role, custody, joined, checked)
          SELECT ${NUMBER}, 'network', ?3, 'admin', '', ?2, ?2
          WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'admin_fid') AND ${NAME_FREE} AND ${KEY_NEW}`)
        .bind(invite, context.now, username, deviceKey)
      : db.prepare(`INSERT INTO members (fid, identity, username, role, custody, joined, checked)
          SELECT ${NUMBER}, 'network', ?3, 'member', '', ?2, ?2
          WHERE EXISTS (SELECT 1 FROM invites WHERE ${OPEN_INVITE}) AND ${NAME_FREE} AND ${KEY_NEW}`)
        .bind(invite, context.now, username, deviceKey),
    db.prepare(`INSERT INTO device_keys (key, fid, custody, issued_at, signature, added, how)
        SELECT ?4, ${NUMBER}, '', ?5, ?6, ?2, 'invite' WHERE ${MADE}`)
      .bind(invite, context.now, username, deviceKey, issued, signature),
    claiming
      ? db.prepare(`INSERT INTO settings (key, value) SELECT 'admin_fid', CAST(${NUMBER} AS TEXT) WHERE ${MADE}
          ON CONFLICT (key) DO NOTHING`).bind(invite, context.now, username)
      : db.prepare(`UPDATE invites SET used = used + 1, uses_left = CASE WHEN uses_left IS NULL THEN NULL ELSE uses_left - 1 END, used_by = ${NUMBER}
          WHERE ${OPEN_INVITE} AND ${MADE}`).bind(invite, context.now, username),
  ]);

  const made = await db.prepare("SELECT m.fid, m.username, m.role FROM device_keys d JOIN members m ON m.fid = d.fid WHERE d.key = ? AND d.how = 'invite'")
    .bind(deviceKey).first<{ fid: number; username: string; role: string }>();
  if (!made) {
    // Nothing was made: someone took the name, or the invite's last use, in between.
    if (await db.prepare("SELECT 1 FROM members WHERE username = ? COLLATE NOCASE").bind(username).first()) {
      throw new HttpError(409, USERNAME_WORDS.taken, "username-taken");
    }
    if (claiming) throw new HttpError(400, "That invite code isn't valid any more.");
    throw await deadInvite(context, invite);
  }
  if (claiming) context.adminFid = made.fid;
  await logStatement(context, claiming ? made.fid : null, claiming ? "claimed with the admin code" : "joined with code", claiming ? { fid: made.fid } : { fid: made.fid, code: invite }).run();
  if (!claiming) notifyJoined(context, made.fid, made.username);
  return json({ fid: made.fid, username: made.username, role: made.role }, 201);
}
