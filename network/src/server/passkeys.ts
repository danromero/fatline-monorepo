import { deviceText, networkOrigin } from "../protocol/approvals.ts";
import { fromHex, toHex } from "../protocol/protobuf.ts";
import { hidesText } from "../protocol/text.ts";
import { deviceSignatureIsValid } from "../protocol/verify.ts";
import { challengeIn, PasskeyError, toBase64url, verifyMadePasskey, verifyUsedPasskey } from "../protocol/webauthn.ts";
import type { Context, Viewer } from "./env.ts";
import { badRequest, field, fromBase64url, HttpError, json, noContent, notFound, readJSON, refused } from "./http.ts";
import { displayUsername } from "./identity.ts";
import { liveDevices, MAX_DEVICES } from "./join.ts";
import { sameBytes, seal } from "./seal.ts";
import { memberRow, settings } from "./store.ts";

/**
 * Passkeys (design/relaunch-plan.md, A1): how a member gets onto a new phone or browser with no
 * recovery phrase and no mail. A signed-in member makes one, on the network's own address. On a new
 * device, using it lets that device's key in, as an invite did for the first; the device then approves
 * a network key and signs in as ever (join.ts).
 *
 * A passkey is as good as the account: whoever holds one can let in a device with every power its
 * member has. So only a session with those powers makes or removes one, never a browser a phone signed
 * in by a scan (docs/NETWORK.md, Browsers), and a passkey goes whenever the account's devices all go:
 * signing out everywhere, leaving, and removal (deletion.ts).
 *
 * A challenge is the network's own: 16 random bytes, when it ends, and a MAC over both with what it's
 * for and whom, so nothing is kept until it's answered. It's good once: an answer that checks out
 * goes in `used_signatures`, as a sign-in's does.
 */

const CHALLENGE_LIFE = 5 * 60;
const MAX_PASSKEYS = 10;

type Purpose = "make" | "use" | "check";

const rpId = (context: Context) => context.host.replace(/:\d+$/, "");
/** What a challenge is for: making one, for this member; using one, to let in this device key; or checking one of this member's, which lets nothing in. */
const words = (purpose: Purpose, whom: number | string) => `passkey ${purpose} ${whom}`;
const REFUSED = "That passkey doesn't check out here.";
const TOO_LATE = "That took too long. Try again.";

/** A challenge for `purpose` and `whom`, the member making one or the device key one lets in: 36 bytes. */
async function mint(context: Context, purpose: Purpose, whom: number | string): Promise<Uint8Array> {
  const body = new Uint8Array(20);
  crypto.getRandomValues(body.subarray(0, 16));
  new DataView(body.buffer).setUint32(16, context.now + CHALLENGE_LIFE);
  const challenge = new Uint8Array(36);
  challenge.set(body);
  challenge.set(await seal(context, words(purpose, whom), body), 20);
  return challenge;
}

/** Whether `challenge` is one this network gave out for this, and still good. Reads no database. */
async function isOurs(context: Context, challenge: Uint8Array | null, purpose: Purpose, whom: number | string): Promise<boolean> {
  if (challenge?.length !== 36) return false;
  const body = challenge.subarray(0, 20);
  if (new DataView(body.buffer, body.byteOffset, 20).getUint32(16) < context.now) return false;
  return sameBytes(challenge.subarray(20), await seal(context, words(purpose, whom), body));
}

/** Takes the challenge out of use, as the statement that does it; it changed a row only the first time. */
function spending(context: Context, challenge: Uint8Array) {
  const body = challenge.subarray(0, 20);
  return context.db.prepare("INSERT INTO used_signatures (signature, expires) VALUES (?, ?) ON CONFLICT (signature) DO NOTHING")
    .bind(`passkey ${toBase64url(challenge)}`, new DataView(body.buffer, body.byteOffset, 20).getUint32(16));
}

function bytesField(body: Record<string, unknown>, name: string, limit: number): Uint8Array {
  const value = body[name];
  const bytes = typeof value === "string" && value.length <= Math.ceil(limit * 4 / 3) + 2 ? fromBase64url(value) : null;
  if (!bytes || bytes.length === 0 || bytes.length > limit) throw badRequest(`${name} should be base64url, at most ${limit} bytes.`);
  return bytes;
}

const expected = (context: Context, challenge: Uint8Array) => ({ challenge, origin: networkOrigin(context.host), rpId: rpId(context) });

/** A passkey's answer that doesn't check out is a 401, with why in words a person can act on. */
function checked<Result>(run: () => Result): Result {
  try {
    return run();
  } catch (error) {
    if (error instanceof PasskeyError) throw new HttpError(401, error.message, "passkey-refused");
    throw error;
  }
}

/** Only a session with all its member's powers makes or removes what can make more of them. */
function notABrowser(viewer: Viewer) {
  if (viewer.browser) throw new HttpError(403, "Sign in here with a passkey, or use Fatline on your phone, to change your passkeys.", "forbidden");
}

/**
 * POST /passkeys/options: what a signed-in member's browser or phone needs to make a passkey here,
 * as WebAuthn's `create` takes it, with the bytes as base64url.
 */
export async function makeOptions(context: Context, viewer: Viewer) {
  notABrowser(viewer);
  const member = await memberRow(context, viewer.fid);
  if (!member) throw refused();
  const name = displayUsername(viewer.fid, member.username);
  const have = await context.db.prepare("SELECT id FROM passkeys WHERE fid = ?").bind(viewer.fid).all<{ id: string }>();
  return json({
    challenge: toBase64url(await mint(context, "make", viewer.fid)),
    rp: { id: rpId(context), name: (await settings(context)).name },
    // The member's number, so a passkey names the same account whatever they're called later.
    user: { id: toBase64url(new TextEncoder().encode(String(viewer.fid))), name, displayName: name },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    excludeCredentials: have.results.map((row) => ({ type: "public-key", id: row.id })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    attestation: "none",
    timeout: CHALLENGE_LIFE * 1000,
  });
}

/** POST /passkeys: `{ clientDataJSON, attestationObject, label? }`, base64url, as the browser's `create` answered. */
export async function addPasskey(context: Context, viewer: Viewer, request: Request) {
  notABrowser(viewer);
  const body = await readJSON(request, 64 * 1024);
  const clientDataJSON = bytesField(body, "clientDataJSON", 4096);
  const attestationObject = bytesField(body, "attestationObject", 16 * 1024);
  // What the device calls it, such as "iPhone" or "Chrome on Mac": one line, shown only to its owner.
  const label = field.optionalString(body, "label", 64)?.trim() || null;
  if (label && hidesText(label)) throw badRequest("label should be one line of text.");
  const challenge = challengeIn(clientDataJSON);
  if (!(await isOurs(context, challenge, "make", viewer.fid))) throw new HttpError(401, TOO_LATE, "passkey-refused");
  const made = checked(() => verifyMadePasskey({ clientDataJSON, attestationObject }, expected(context, challenge!)));
  const id = toBase64url(made.id);
  // One batch: the challenge is spent and the passkey kept together, and only the first answer to it keeps one.
  const [spent, added] = await context.db.batch([
    spending(context, challenge!),
    context.db.prepare(`INSERT INTO passkeys (id, fid, public_key, sign_count, synced, label, added)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE changes() = 1 AND (SELECT COUNT(*) FROM passkeys WHERE fid = ?2) < ?8 ON CONFLICT (id) DO NOTHING`)
      .bind(id, viewer.fid, toHex(made.publicKey), made.signCount, made.synced ? 1 : 0, label, context.now, MAX_PASSKEYS),
  ]);
  if (spent!.meta.changes === 0) throw new HttpError(401, TOO_LATE, "passkey-refused");
  if (added!.meta.changes === 0) {
    const there = await context.db.prepare("SELECT fid FROM passkeys WHERE id = ?").bind(id).first<{ fid: number }>();
    if (there) throw new HttpError(409, "That passkey is already in use here.", "passkey-known");
    throw new HttpError(409, `That's ${MAX_PASSKEYS} passkeys already. Remove one first.`, "too-many-passkeys");
  }
  return json({ id, added: context.now, label }, 201);
}

/** GET /passkeys: the member's own, newest first. */
export async function myPasskeys(context: Context, viewer: Viewer) {
  const rows = await context.db.prepare("SELECT id, label, added, used, synced FROM passkeys WHERE fid = ? ORDER BY added DESC, id")
    .bind(viewer.fid).all<{ id: string; label: string | null; added: number; used: number | null; synced: number }>();
  return json({ passkeys: rows.results.map((row) => ({ id: row.id, label: row.label, added: row.added, used: row.used, synced: row.synced === 1 })) });
}

/** DELETE /passkeys/{id}: one of the member's own. Devices it let in stay signed in. */
export async function removePasskey(context: Context, viewer: Viewer, id: string) {
  notABrowser(viewer);
  const removed = await context.db.prepare("DELETE FROM passkeys WHERE id = ? AND fid = ?").bind(id, viewer.fid).run();
  if (removed.meta.changes === 0) throw notFound("No such passkey.");
  return noContent();
}

/**
 * POST /passkeys/check/options: what a signed-in member's phone needs to check one of their passkeys
 * here, as WebAuthn's `get` takes it, naming their own. The challenge is for checking, by this member:
 * its answer can't be turned to let a device in, which takes a challenge made for that device's key.
 */
export async function checkOptions(context: Context, viewer: Viewer) {
  notABrowser(viewer);
  const have = await context.db.prepare("SELECT id FROM passkeys WHERE fid = ? ORDER BY added DESC, id").bind(viewer.fid).all<{ id: string }>();
  if (have.results.length === 0) throw notFound("No passkey to check.");
  return json({
    challenge: toBase64url(await mint(context, "check", viewer.fid)),
    rpId: rpId(context),
    allowCredentials: have.results.map((row) => ({ type: "public-key", id: row.id })),
    userVerification: "required",
    timeout: CHALLENGE_LIFE * 1000,
  });
}

/**
 * POST /passkeys/check: `{ id, clientDataJSON, authenticatorData, signature }`, as the phone's `get`
 * answered, base64url. Checks that one of the member's own passkeys answers for this network, as a
 * sign-in would, and lets nothing in: it marks when the passkey last answered (`used`), which the
 * member's list and the admin's show. For a passkey saved ahead of the day it can sign anyone in
 * (a member who came with Farcaster), this is the only proof that what the phone holds is what the
 * network kept. Answers `{ id, used }`.
 */
export async function checkPasskey(context: Context, viewer: Viewer, request: Request) {
  notABrowser(viewer);
  const body = await readJSON(request, 64 * 1024);
  const id = toBase64url(bytesField(body, "id", 1023));
  const clientDataJSON = bytesField(body, "clientDataJSON", 4096);
  const authenticatorData = bytesField(body, "authenticatorData", 1024);
  const signature = bytesField(body, "signature", 256);
  const challenge = challengeIn(clientDataJSON);
  if (!(await isOurs(context, challenge, "check", viewer.fid))) throw new HttpError(401, TOO_LATE, "passkey-refused");
  // Only their own: someone else's passkey is no more here than one nobody has.
  const row = await context.db.prepare("SELECT public_key, sign_count FROM passkeys WHERE id = ? AND fid = ?").bind(id, viewer.fid)
    .first<{ public_key: string; sign_count: number }>();
  if (!row) throw notFound("No such passkey.");
  let used: { signCount: number };
  try {
    used = verifyUsedPasskey({ clientDataJSON, authenticatorData, signature }, fromHex(row.public_key)!, expected(context, challenge!));
  } catch (error) {
    if (error instanceof PasskeyError) throw new HttpError(401, REFUSED, "passkey-refused");
    throw error;
  }
  if ((used.signCount !== 0 || row.sign_count !== 0) && used.signCount <= row.sign_count) {
    throw new HttpError(401, "That passkey was copied. Remove it and make a new one.", "passkey-refused");
  }
  const [spent, marked] = await context.db.batch([
    spending(context, challenge!),
    context.db.prepare("UPDATE passkeys SET sign_count = ?1, used = ?2 WHERE id = ?3 AND fid = ?4 AND changes() = 1").bind(used.signCount, context.now, id, viewer.fid),
  ]);
  if (spent!.meta.changes === 0) throw new HttpError(401, TOO_LATE, "passkey-refused");
  if (marked!.meta.changes === 0) throw notFound("No such passkey.");
  return json({ id, used: context.now });
}

/**
 * POST /passkeys/signin/options: `{ deviceKey }`, the key the new device wants let in. Answers what it
 * needs to use a passkey here, as WebAuthn's `get` takes it. The challenge is for that device key
 * alone, so the passkey's answer can't be turned to let in another. It names no passkeys, so it says
 * nothing about who is a member: the device offers whichever of its own belong to this address. It
 * writes nothing.
 */
export async function useOptions(context: Context, request: Request) {
  const deviceKey = field.hex(await readJSON(request), "deviceKey", 32);
  return json({
    challenge: toBase64url(await mint(context, "use", deviceKey)),
    rpId: rpId(context),
    userVerification: "required",
    timeout: CHALLENGE_LIFE * 1000,
  });
}

/**
 * POST /passkeys/signin: `{ id, clientDataJSON, authenticatorData, signature, deviceKey, deviceSignature }`,
 * the first four as the browser's `get` answered, base64url. `deviceSignature` is the new device key's
 * own, over `deviceText` with the challenge as its request: nobody hands a member a key they don't hold.
 * The passkey's member gets `deviceKey` as a device of theirs, and the answer says who they are:
 * `{ fid, username, role }`. The device then joins with a network key, as one an invite let in does.
 */
export async function useForDevice(context: Context, request: Request) {
  const body = await readJSON(request, 64 * 1024);
  const id = toBase64url(bytesField(body, "id", 1023));
  const clientDataJSON = bytesField(body, "clientDataJSON", 4096);
  const authenticatorData = bytesField(body, "authenticatorData", 1024);
  const signature = bytesField(body, "signature", 256);
  const deviceKey = field.hex(body, "deviceKey", 32);
  const deviceSignature = field.hex(body, "deviceSignature", 64);

  // Nothing is read or written for a challenge this network didn't give out, or a key the sender doesn't hold.
  const challenge = challengeIn(clientDataJSON);
  if (!(await isOurs(context, challenge, "use", deviceKey))) throw new HttpError(401, TOO_LATE, "passkey-refused");
  if (!deviceSignatureIsValid(context.host, fromHex(deviceKey)!, toBase64url(challenge!), deviceSignature)) {
    throw new HttpError(401, "That signature doesn't check out.", "passkey-refused");
  }
  const row = await context.db
    .prepare(`SELECT p.fid, p.public_key, p.sign_count, m.username FROM passkeys p JOIN members m ON m.fid = p.fid WHERE p.id = ?`)
    .bind(id).first<{ fid: number; public_key: string; sign_count: number; username: string | null }>();
  // The same answer for a passkey nobody here has and for one that doesn't check out.
  if (!row) throw new HttpError(401, REFUSED, "passkey-refused");
  let used: { signCount: number };
  try {
    used = verifyUsedPasskey({ clientDataJSON, authenticatorData, signature }, fromHex(row.public_key)!, expected(context, challenge!));
  } catch (error) {
    if (error instanceof PasskeyError) throw new HttpError(401, REFUSED, "passkey-refused");
    throw error;
  }
  // A passkey that counts its uses only counts up: one that didn't means two copies of a key. Synced
  // passkeys never count, and always say 0.
  if ((used.signCount !== 0 || row.sign_count !== 0) && used.signCount <= row.sign_count) {
    throw new HttpError(401, "That passkey was copied. Remove it and make a new one.", "passkey-refused");
  }

  const known = await context.db.prepare("SELECT fid, revoked FROM device_keys WHERE key = ?").bind(deviceKey)
    .first<{ fid: number; revoked: number | null }>();
  // Someone else's key, or one that was signed out: the device makes a new one and asks again.
  if (known && (known.fid !== row.fid || known.revoked !== null)) throw new HttpError(409, "This device needs a new key for this network.", "device-known");
  // The admin is never shut out by the device limit, since only the admin could let them back in.
  if (!known && row.fid !== context.adminFid && (await liveDevices(context, row.fid)) >= MAX_DEVICES) {
    throw new HttpError(429, "This account has too many devices on this network. The admin can sign you out everywhere, so you can start again.");
  }
  const [spent, marked] = await context.db.batch([
    spending(context, challenge!),
    context.db.prepare("UPDATE passkeys SET sign_count = ?1, used = ?2 WHERE id = ?3 AND changes() = 1").bind(used.signCount, context.now, id),
    context.db.prepare(`INSERT INTO device_keys (key, fid, custody, issued_at, signature, added, how)
        SELECT ?1, ?2, '', ?3, ?4, ?3, 'passkey' WHERE changes() = 1 ON CONFLICT (key) DO NOTHING`)
      .bind(deviceKey, row.fid, context.now, deviceSignature),
  ]);
  if (spent!.meta.changes === 0) throw new HttpError(401, TOO_LATE, "passkey-refused");
  // The passkey went between the read and the write, so no device came in.
  if (marked!.meta.changes === 0) throw new HttpError(401, REFUSED, "passkey-refused");
  return json({ fid: row.fid, username: displayUsername(row.fid, row.username), role: context.adminFid === row.fid ? "admin" : "member" });
}
