import { INVITE_CODE } from "../protocol/approvals.ts";
import { fromHex } from "../protocol/protobuf.ts";
import { hidesText } from "../protocol/text.ts";
import { linkSignatureIsValid, networkApprovalIsValid, sessionSignatureIsValid } from "../protocol/verify.ts";
import { roleOf, webOn } from "./env.ts";
import type { Context, Viewer } from "./env.ts";
import { badRequest, base64url, field, HttpError, json, noContent, notFound, problem, readJSON, refused, sha256Hex } from "./http.ts";
import { memberRow } from "./store.ts";
import { appOf } from "./appversion.ts";
import { leftFarcaster } from "./leaving.ts";
import { checkDaily, countDaily, DAILY, today } from "./daily.ts";
import { pushFields, targetStatements } from "./push.ts";

const APPROVAL_WINDOW = 10 * 60;
const SESSION_WINDOW = 5 * 60;
const SESSION_LIFETIME = 30 * 24 * 60 * 60;
const TOO_MANY_SIGNINS = "That's a lot of signing in for one day. Try again tomorrow.";
/**
 * Devices an account can have on a network at once. Revoked ones don't count, and neither do ones
 * neither added nor signed in within ACTIVE_DEVICE, since an app that's deleted never says so.
 */
export const MAX_DEVICES = 10;
const ACTIVE_DEVICE = 30 * 24 * 60 * 60;

/** How many of an account's devices count toward MAX_DEVICES now. */
export async function liveDevices(context: Context, fid: number): Promise<number> {
  const devices = await context.db
    .prepare(`SELECT COUNT(*) AS count FROM device_keys d WHERE d.fid = ?1 AND d.revoked IS NULL AND (d.added > ?2 OR EXISTS (
        SELECT 1 FROM network_keys n JOIN sessions s ON s.network_key = n.key AND s.fid = ?1
        WHERE n.fid = ?1 AND n.device_key = d.key AND s.expires > ?3))`)
    // A session that hasn't expired was started within its 30 days, the same as ACTIVE_DEVICE.
    .bind(fid, context.now - ACTIVE_DEVICE, context.now)
    .first<{ count: number }>();
  return devices?.count ?? 0;
}
/**
 * Network keys kept per account. Past this, some go, and a device whose key went joins again with its
 * own. Which: ended ones first, then ones nobody is signed in with, then the oldest, and never the one
 * being added. So a run of browser sign-ins doesn't push out the phone that approved them.
 */
const MAX_NETWORK_KEYS = 10;
/** The account's keys past the cap, with the FID as ?1, the key being added as ?2, now as ?3, and the cap as ?4. */
const KEYS_PAST_CAP = `SELECT n.key FROM network_keys n WHERE n.fid = ?1
  ORDER BY (n.key = ?2) DESC, (n.revoked IS NULL) DESC,
    EXISTS (SELECT 1 FROM sessions s WHERE s.fid = ?1 AND s.network_key = n.key AND s.expires > ?3) DESC, n.rowid DESC
  LIMIT -1 OFFSET ?4`;
/** Sessions kept per account. Past this, the oldest end. */
const MAX_SESSIONS = 20;

/**
 * POST /join: a device the network already took lets one of its network keys in, for a new key, a key
 * repair, or a browser it approves. Every device key here is one the network took itself: an invite
 * opened its account (accounts.ts), a passkey or a welcome-back link let it in, or, before the network
 * left Farcaster, a custody address approved it (`how` = "custody"). Builds that knew Farcaster still
 * send that custody approval with every join from such a device; it's ignored, since nothing here asks
 * Optimism any more. A device key the network doesn't know is refused: with a custody approval, by
 * `left-farcaster`, since a recovery phrase lets nobody in now.
 */
export async function join(context: Context, request: Request) {
  const body = await readJSON(request);
  const fid = field.integer(body, "fid");
  if (fid < 1) throw badRequest("fid should be a whole number.");
  const deviceKey = field.hex(body, "deviceKey", 32);
  const networkKey = field.hex(body, "networkKey", 32);
  // A custody address's approval, from a device a Farcaster account let in before the network left.
  const custodyApproved = body.deviceApproval !== undefined && body.deviceApproval !== null && field.object(body, "deviceApproval") !== null;
  const networkApproval = field.object(body, "networkApproval");
  const issued = field.integer(networkApproval, "issued");
  const networkSignature = field.hex(networkApproval, "signature", 64);
  // Older builds sent an invite or a picture with a join, which opened a Farcaster account. Checked, and
  // otherwise unused: an invite opens an account at POST /accounts.
  const invite = field.optionalString(body, "invite", 128);
  if (invite !== undefined && !INVITE_CODE.test(invite)) throw badRequest("That isn't an invite code.");
  field.optionalString(body, "avatar", 1024);
  // What the device calls this key, when it's a browser's: "Chrome on Mac". Kept as the device sent it.
  const label = field.optionalString(body, "label", 64)?.trim() || null;
  // One line, and nothing that hides or reverses text: it's shown as the browser's name on every device.
  if (label && hidesText(label)) throw badRequest("label should be one line of text.");
  // What a device with a key of its own calls this one, for its member's list. Kept only for a device
  // the network took itself, and never with a label: it names a key, and limits nothing.
  const name = field.optionalString(body, "name", 64)?.trim() || null;
  if (name && hidesText(name)) throw badRequest("name should be one line of text.");
  const push = body.push === undefined || body.push === null ? undefined : pushFields(context.env, field.object(body, "push"));

  if (Math.abs(context.now - issued) > APPROVAL_WINDOW) throw new HttpError(401, "Your device's clock is off. Check the time and try again.");
  if (!networkApprovalIsValid(context.host, fid, fromHex(deviceKey)!, fromHex(networkKey)!, { issued, signature: networkSignature })) {
    throw new HttpError(401, "That network key wasn't approved by this device.");
  }

  const known = await context.db
    .prepare("SELECT fid, revoked, how FROM device_keys WHERE key = ?")
    .bind(deviceKey)
    .first<{ fid: number; revoked: number | null; how: string }>();
  if (!known) {
    if (!custodyApproved) throw new HttpError(401, "This network doesn't know that device.");
    throw (await leftFarcaster(context)) !== null ? problem("left-farcaster") : problem("left-farcaster", NO_FARCASTER);
  }
  if (known.fid !== fid || known.revoked !== null) throw new HttpError(401, "This device isn't signed in to that account any more.");
  // An account that's gone leaves nothing to join.
  if (!(await memberRow(context, fid))) throw refused();

  const existingKey = await context.db.prepare("SELECT fid, revoked FROM network_keys WHERE key = ?").bind(networkKey).first<{ fid: number; revoked: number | null }>();
  if (existingKey && (existingKey.fid !== fid || existingKey.revoked !== null)) throw new HttpError(401, "Make a new network key and try again.");
  // Where the key hears from the network is set here only as the key arrives. A member's join is
  // readable by every member (GET /keys/{key}), so sent again with someone else's `push` it would hand
  // them that member's notes.
  const takesPush = !existingKey;

  const keyWrites = [
    context.db
      .prepare(`INSERT INTO network_keys (key, fid, device_key, issued, signature, added, label, name) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
        WHERE EXISTS (SELECT 1 FROM device_keys WHERE key = ?3 AND fid = ?2 AND revoked IS NULL) ON CONFLICT (key) DO NOTHING`)
      .bind(networkKey, fid, deviceKey, issued, networkSignature, context.now, label, known.how !== "custody" && !label ? name : null),
    // Keys past MAX_NETWORK_KEYS go, with their sessions, so no one can add rows without end. Ending
    // their sessions first only moves them further back in the same order, so each statement picks the same keys.
    context.db.prepare(`DELETE FROM sessions WHERE fid = ?1 AND network_key IN (${KEYS_PAST_CAP})`).bind(fid, networkKey, context.now, MAX_NETWORK_KEYS),
    context.db.prepare(`DELETE FROM push_targets WHERE network_key IN (${KEYS_PAST_CAP})`).bind(fid, networkKey, context.now, MAX_NETWORK_KEYS),
    context.db.prepare(`DELETE FROM network_keys WHERE key IN (${KEYS_PAST_CAP})`).bind(fid, networkKey, context.now, MAX_NETWORK_KEYS),
    ...(push && takesPush ? targetStatements(context, fid, networkKey, push) : []),
  ];

  // Anyone can call this, so the account's own day counts it, now that its key is shown to be its own.
  await checkDaily(context, fid, "joins", "That's a lot of joins for one day. Try again tomorrow.");
  await countDaily(context, fid, "joins").run();
  await context.db.batch(keyWrites);
  return json({ status: "approved" });
}

/** An invite code that can still let someone in, as a condition with the code as `?1` and now as `?2`. */
export const GOOD_CODE = "code = ?1 AND revoked IS NULL AND (expires IS NULL OR expires > ?2) AND (uses_left IS NULL OR uses_left > 0)";

/** What `left-farcaster` says on a network that never had Farcaster accounts. */
const NO_FARCASTER = "This network has no Farcaster accounts, so a recovery phrase doesn't sign in here. Open the invite you were sent, or sign in with your passkey.";

/** POST /session. */
export async function session(context: Context, request: Request) {
  const body = await readJSON(request);
  const fid = field.integer(body, "fid");
  const networkKey = field.hex(body, "networkKey", 32);
  const issued = field.integer(body, "issued");
  const nonce = field.hex(body, "nonce", 16);
  const signature = field.hex(body, "signature", 64);
  if (Math.abs(context.now - issued) > SESSION_WINDOW) throw new HttpError(401, "Your device's clock is off. Check the time and try again.");
  if (!sessionSignatureIsValid(context.host, fid, fromHex(networkKey)!, issued, nonce, signature)) throw new HttpError(401, "That signature doesn't check out.");

  // A key whose device went, as one an invite let in goes when its member leaves or is removed, is a
  // signed-out key, not an unknown one: its network key stays, ended.
  const key = await context.db
    .prepare(`SELECT n.fid, n.revoked, d.key AS device, d.revoked AS device_revoked FROM network_keys n LEFT JOIN device_keys d ON d.key = n.device_key WHERE n.key = ?`)
    .bind(networkKey)
    .first<{ fid: number; revoked: number | null; device: string | null; device_revoked: number | null }>();
  if (!key || key.fid !== fid) throw new HttpError(401, "This network doesn't know that key. Join again.");
  // A signed-out or revoked key writes nothing, so a thief who kept one can't spend its owner's day.
  if (key.revoked !== null || key.device === null || key.device_revoked !== null) throw refused();

  // Anyone can call this, so the account's own day counts it, now that the key is shown to be live and
  // its own. Past the day's sign-ins, nothing is written.
  await checkDaily(context, fid, "signins", TOO_MANY_SIGNINS);
  // The signature goes in, so it can't be used again, only while the day has sign-ins left, and the
  // sign-in is counted only if it went in. One batch, so sign-ins sent at once get exactly what's left.
  const [used] = await context.db.batch([
    context.db.prepare(`INSERT INTO used_signatures (signature, expires) SELECT ?1, ?2
        WHERE COALESCE((SELECT count FROM daily_counts WHERE fid = ?3 AND day = ?4 AND kind = 'signins'), 0) < ?5
        ON CONFLICT (signature) DO NOTHING`)
      .bind(signature, issued + SESSION_WINDOW, fid, today(context), DAILY.signins),
    context.db.prepare(`INSERT INTO daily_counts (fid, day, kind, count) SELECT ?1, ?2, 'signins', 1 WHERE changes() = 1
        ON CONFLICT (fid, day, kind) DO UPDATE SET count = count + 1`)
      .bind(fid, today(context)),
  ]);
  if (used!.meta.changes === 0) {
    await checkDaily(context, fid, "signins", TOO_MANY_SIGNINS);
    throw new HttpError(401, "That signature was already used.");
  }
  if (!(await memberRow(context, fid))) throw refused();

  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const expires = context.now + SESSION_LIFETIME;
  await context.db.batch([
    context.db.prepare("INSERT INTO sessions (token, fid, network_key, expires, app) VALUES (?, ?, ?, ?, ?)").bind(await sha256Hex(token), fid, networkKey, expires, appOf(request)),
    context.db.prepare("DELETE FROM sessions WHERE rowid IN (SELECT rowid FROM sessions WHERE fid = ? ORDER BY rowid DESC LIMIT -1 OFFSET ?)")
      .bind(fid, MAX_SESSIONS),
  ]);
  return json({ token, expires });
}

/**
 * POST /link. A browser's key is approved by a member's device, which sends the join for it, so the
 * browser can't know whose key it is until it asks here. Signed by the key itself, so only its holder
 * learns the answer, and checked before anything is read. Writes nothing.
 */
export async function link(context: Context, request: Request) {
  if (!webOn(context.env)) throw notFound();
  const body = await readJSON(request);
  const networkKey = field.hex(body, "networkKey", 32);
  const issued = field.integer(body, "issued");
  const nonce = field.hex(body, "nonce", 16);
  const signature = field.hex(body, "signature", 64);
  if (Math.abs(context.now - issued) > SESSION_WINDOW) throw new HttpError(401, "Your device's clock is off. Check the time and try again.");
  if (!linkSignatureIsValid(context.host, fromHex(networkKey)!, issued, nonce, signature)) throw new HttpError(401, "That signature doesn't check out.");

  const key = await context.db
    .prepare(`SELECT n.fid, n.revoked, d.revoked AS device_revoked,
        EXISTS (SELECT 1 FROM members m WHERE m.fid = n.fid) AS member
      FROM network_keys n JOIN device_keys d ON d.key = n.device_key WHERE n.key = ?`)
    .bind(networkKey)
    .first<{ fid: number; revoked: number | null; device_revoked: number | null; member: number }>();
  if (!key) throw problem("not-linked");
  if (key.revoked !== null || key.device_revoked !== null || !key.member) throw refused();
  return json({ fid: key.fid, status: "approved" });
}

/** GET /me/keys. The member's own live keys, newest first: each device's, and each browser a device approved. */
export async function myKeys(context: Context, viewer: Viewer) {
  const { results } = await context.db
    .prepare(`SELECT n.key, n.label, n.name, n.added,
        EXISTS (SELECT 1 FROM sessions s WHERE s.fid = n.fid AND s.network_key = n.key AND s.expires > ?2) AS signed_in
      FROM network_keys n JOIN device_keys d ON d.key = n.device_key
      WHERE n.fid = ?1 AND n.revoked IS NULL AND d.revoked IS NULL ORDER BY n.rowid DESC`)
    .bind(viewer.fid, context.now)
    .all<{ key: string; label: string | null; name: string | null; added: number; signed_in: number }>();
  return json({
    keys: results.map((row) => ({
      key: row.key, label: row.label, ...(row.name ? { name: row.name } : {}), added: row.added, current: row.key === viewer.networkKey, signedIn: row.signed_in === 1,
    })),
  });
}

/**
 * DELETE /me/keys/{key}. Ends one of the member's own keys for good, with its sessions and its
 * notifications: signing a browser out from another device. The key can't be approved again, so that
 * browser makes a new one. Posts it signed stay, and still check out (GET /keys/{key}).
 */
export async function endKey(context: Context, viewer: Viewer, key: string) {
  // A browser signs out browsers, itself included, and never an app: one approved by mistake can't
  // lock the person's phone out.
  if (viewer.browser) {
    const target = await context.db.prepare("SELECT label FROM network_keys WHERE key = ?1 AND fid = ?2 AND revoked IS NULL")
      .bind(key, viewer.fid).first<{ label: string | null }>();
    if (target && target.label === null) throw new HttpError(403, "Sign an app out from the app itself.");
  }
  const [ended] = await context.db.batch([
    context.db.prepare("UPDATE network_keys SET revoked = ?1 WHERE key = ?2 AND fid = ?3 AND revoked IS NULL").bind(context.now, key, viewer.fid),
    // A device a passkey, an invite or a link let in is done once its last key ends, so it stops counting
    // toward the account's ten. One a custody address approved before the network left Farcaster stays,
    // as it always has, so that phone can still join again with a new key (builds 40 and 41 do).
    context.db.prepare(`UPDATE device_keys SET revoked = ?1 WHERE fid = ?3 AND how != 'custody' AND revoked IS NULL
        AND key = (SELECT device_key FROM network_keys WHERE key = ?2 AND fid = ?3)
        AND NOT EXISTS (SELECT 1 FROM network_keys n WHERE n.fid = ?3 AND n.device_key = device_keys.key AND n.revoked IS NULL)`).bind(context.now, key, viewer.fid),
    context.db.prepare("DELETE FROM push_targets WHERE network_key = ?1 AND fid = ?2").bind(key, viewer.fid),
    context.db.prepare("DELETE FROM sessions WHERE fid = ?2 AND network_key = ?1").bind(key, viewer.fid),
  ]);
  if (ended!.meta.changes === 0) throw problem("no-own-key");
  return noContent();
}

/** The bearer token a request carries, or null. */
function bearer(request: Request) {
  return /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
}

/**
 * DELETE /session. Ends the token the request carries, and the device stops hearing from the network.
 * Its keys stay, so it can sign in again.
 */
export async function endSession(context: Context, request: Request, viewer: Viewer) {
  const token = bearer(request);
  const statements = [context.db.prepare("DELETE FROM push_targets WHERE network_key = ?").bind(viewer.networkKey)];
  if (token) statements.push(context.db.prepare("DELETE FROM sessions WHERE token = ?").bind(await sha256Hex(token)));
  await context.db.batch(statements);
  return noContent();
}

/** The signed-in member a request's bearer token belongs to. */
export async function viewer(context: Context, request: Request): Promise<Viewer> {
  const token = bearer(request);
  if (!token) throw new HttpError(401, "Sign in to this network.");
  const hashed = await sha256Hex(token);
  const row = await context.db
    .prepare(`SELECT s.fid, s.network_key, s.app, n.label FROM sessions s
      JOIN network_keys n ON n.key = s.network_key AND n.revoked IS NULL
      JOIN members m ON m.fid = s.fid
      WHERE s.token = ? AND s.expires > ?`)
    .bind(hashed, context.now)
    .first<{ fid: number; network_key: string; app: string | null; label: string | null }>();
  if (!row) throw new HttpError(401, "Sign in to this network again.");
  // Which app this session's device runs, for the admin pages' Members: who would be told to update when
  // the network leaves Farcaster. Written only when it changes, so once per update.
  const app = appOf(request);
  if (app !== null && app !== row.app) await context.db.prepare("UPDATE sessions SET app = ? WHERE token = ?").bind(app, hashed).run();
  // A key approved with a name is a browser's, signed in by one tap on a phone. It's a member there and
  // never the admin, so a browser approved by mistake can't reach the admin's routes or pages.
  const browser = row.label !== null;
  return { fid: row.fid, role: browser ? "member" : roleOf(context, row.fid), networkKey: row.network_key, browser };
}
