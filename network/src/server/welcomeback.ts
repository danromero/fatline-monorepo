import { networkOrigin } from "../protocol/approvals.ts";
import { fromHex } from "../protocol/protobuf.ts";
import { deviceSignatureIsValid } from "../protocol/verify.ts";
import type { Context, Viewer } from "./env.ts";
import { signOutStatements } from "./deletion.ts";
import { base64url, field, HttpError, json, notFound, problem, readJSON, sha256Hex } from "./http.ts";
import { displayUsername } from "./identity.ts";
import { logStatement, memberRow } from "./store.ts";

/**
 * Welcome-back links (design/relaunch-plan.md, A1): the way back in for a member with no device and no
 * passkey, or one the admin signed out everywhere. The admin makes one for that member and sends it
 * however they'd send something only that person should open. It's good once, for a day, and whoever
 * opens it first is signed in as the member, so it's as good as the account until then. Only its
 * SHA-256 is kept. A member has one at most, so there is nothing to sweep: a new one replaces the old,
 * and leaving, removal and signing out take it.
 */

const LIFE = 24 * 60 * 60;
const CODE = /^[A-Za-z0-9_-]{43}$/;

/**
 * POST /admin/members/{fid}/welcome-back: `{ signOut? }`. Makes a link for that member, ending any made
 * before. With `signOut`, every device of theirs is signed out first, for a phone that was lost or
 * stolen. Answers `{ link, code, expires }`.
 */
export async function make(context: Context, viewer: Viewer, fidText: string, request: Request) {
  const body = await readJSON(request);
  return json(await makeLink(context, viewer, Number(fidText), body.signOut === true), 201);
}

/** Makes the link, for the route above and for the admin pages' button. */
export async function makeLink(context: Context, viewer: Viewer, fid: number, signOut: boolean) {
  const member = await memberRow(context, fid);
  if (!member) throw problem("no-member");
  const code = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const expires = context.now + LIFE;
  await context.db.batch([
    ...(signOut ? signOutStatements(context, fid) : []),
    context.db.prepare("DELETE FROM welcome_back WHERE fid = ?").bind(fid),
    context.db.prepare("INSERT INTO welcome_back (code, fid, by, created, expires) VALUES (?, ?, ?, ?, ?)").bind(await sha256Hex(code), fid, viewer.fid, context.now, expires),
    logStatement(context, viewer.fid, signOut ? "signed out, and made a welcome-back link" : "made a welcome-back link", { fid, username: member.username }),
  ]);
  // The code rides after the #, which a browser keeps to itself: no server's log and no link preview sees it.
  return { link: `${networkOrigin(context.host)}/b#${code}`, code, expires, username: member.username };
}

/**
 * POST /welcome-back: `{ code, deviceKey, deviceSignature }`, the signature the new device key's own
 * over `deviceText` with the code as its request. The link's member gets `deviceKey` as a device of
 * theirs, and the answer says who they are: `{ fid, username, role }`. The device then joins with a
 * network key, as one an invite let in does. The link is spent. The same device asking again with it
 * gets the same answer.
 */
export async function open(context: Context, request: Request) {
  const body = await readJSON(request);
  const code = field.optionalString(body, "code", 64);
  if (code === undefined || !CODE.test(code)) throw notFound("That link isn't valid.");
  const deviceKey = field.hex(body, "deviceKey", 32);
  const deviceSignature = field.hex(body, "deviceSignature", 64);
  const key = fromHex(deviceKey)!;
  if (!deviceSignatureIsValid(context.host, key, code, deviceSignature)) throw new HttpError(401, "That signature doesn't check out.");

  // A key the network has seen. The same device asking again with the link it spent, after its answer
  // was lost, gets the same answer, so a lost reply costs nothing: the row the link made keeps that
  // device's signature over this code, which only the device could make. That holds for the link's
  // day, while the device is live and its member here. Any other key, the device replaces, and asks again.
  const known = await context.db
    .prepare("SELECT d.fid, d.how, d.signature, d.revoked, d.added, m.fid AS member, m.username FROM device_keys d LEFT JOIN members m ON m.fid = d.fid WHERE d.key = ?")
    .bind(deviceKey).first<{ fid: number; how: string; signature: string; revoked: number | null; added: number; member: number | null; username: string | null }>();
  if (known) {
    const again = known.how === "admin" && known.revoked === null && known.member !== null && known.added > context.now - LIFE &&
      deviceSignatureIsValid(context.host, key, code, known.signature);
    if (again) return answer(context, known.fid, known.username);
    throw new HttpError(409, "This device needs a new key for this network.", "device-known");
  }

  const hash = await sha256Hex(code);
  const row = await context.db
    .prepare("SELECT w.fid, m.username FROM welcome_back w JOIN members m ON m.fid = w.fid WHERE w.code = ?1 AND w.expires > ?2")
    .bind(hash, context.now).first<{ fid: number; username: string | null }>();
  if (!row) throw new HttpError(404, "That link was already used, or it's more than a day old. Ask for a new one.", "link-used");
  // The link goes and the device comes in together, and only for whoever spends the link first.
  const [spent] = await context.db.batch([
    context.db.prepare("DELETE FROM welcome_back WHERE code = ?1 AND expires > ?2").bind(hash, context.now),
    context.db.prepare(`INSERT INTO device_keys (key, fid, custody, issued_at, signature, added, how)
        SELECT ?1, ?2, '', ?3, ?4, ?3, 'admin' WHERE changes() = 1 AND EXISTS (SELECT 1 FROM members WHERE fid = ?2)
        ON CONFLICT (key) DO NOTHING`).bind(deviceKey, row.fid, context.now, deviceSignature),
  ]);
  if (spent!.meta.changes === 0) throw new HttpError(404, "That link was already used, or it's more than a day old. Ask for a new one.", "link-used");
  await logStatement(context, null, "signed in with a welcome-back link", { fid: row.fid, username: row.username }).run();
  return answer(context, row.fid, row.username);
}

/** Who the link let in: `{ fid, username, role }`. */
const answer = (context: Context, fid: number, username: string | null) =>
  json({ fid, username: displayUsername(fid, username), role: context.adminFid === fid ? "admin" : "member" });
