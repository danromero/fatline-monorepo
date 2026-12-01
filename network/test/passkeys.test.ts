import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { NetworkClient } from "../client/client.ts";
import { Ed25519Key, signSession } from "../client/keys.ts";
import { SoftPasskey } from "../client/passkey.ts";
import type { Bend } from "../client/passkey.ts";
import { deviceText } from "../src/protocol/approvals.ts";
import { toHex } from "../src/protocol/protobuf.ts";
import { alice, bob, carol, erin, now, rejects, useCabin } from "./fixtures.ts";

/**
 * Passkeys on a running network: a signed-in member makes one, and a new device uses it to be let in.
 * Against the real Worker
 * on a local D1, with a passkey kept in memory standing in for a phone's.
 */

const fixture = useCabin({ WEB: "on" });
const { as } = fixture;
const host = () => fixture.network.host;
const origin = () => `http://${host()}`;
const from = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const send = (path: string, body?: unknown, token?: string, method = "POST") => fixture.network.fetch(`/api/v1${path}`, {
  method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
});
const invite = async () => (await as(alice).createInvite({})).code;

/** What a new device sends to be let in with `passkey`: a key of its own, the challenge made for it, and both signatures. */
async function answer(passkey: SoftPasskey, bend: Bend = {}, device = Ed25519Key.random()) {
  const deviceKey = toHex(device.publicKey);
  const asked = (await (await send("/passkeys/signin/options", { deviceKey })).json()) as { challenge: string };
  return {
    ...passkey.use({ origin: origin(), challenge: from(asked.challenge) }, bend),
    deviceKey, deviceSignature: device.signText(deviceText(host(), device.publicKey, asked.challenge)),
  };
}

describe("a member's passkey", () => {
  let ada: NetworkClient;
  let passkey: SoftPasskey;

  test("is made signed in, for this network's address, and listed as theirs", async () => {
    ada = await NetworkClient.openAccount(host(), { invite: await invite(), username: "ada" });
    assert.equal(await ada.signIn(), "approved");
    const asked = (await (await send("/passkeys/options", undefined, ada.membership.token)).json()) as Record<string, any>;
    assert.equal(asked.rp.id, "localhost");
    assert.equal(asked.rp.name, "Cabin");
    assert.equal(asked.user.name, "ada");
    assert.equal(new TextDecoder().decode(from(asked.user.id)), String(ada.fid));
    assert.deepEqual(asked.authenticatorSelection, { residentKey: "required", userVerification: "required" });
    assert.deepEqual(asked.excludeCredentials, []);

    passkey = await ada.makePasskey("iPhone");
    const [listed] = await ada.passkeys();
    assert.equal(listed!.label, "iPhone");
    assert.equal(listed!.synced, true);
    assert.equal(listed!.used, null);
    assert.deepEqual(await as(bob).passkeys(), [], "nobody else's list has it");
    const again = (await (await send("/passkeys/options", undefined, ada.membership.token)).json()) as Record<string, any>;
    assert.deepEqual(again.excludeCredentials, [{ type: "public-key", id: listed!.id }]);
  });

  test("lets a new device in, which then signs in and posts as them", async () => {
    const phone = await NetworkClient.signInWithPasskey(host(), passkey);
    assert.equal(phone.fid, ada.fid);
    assert.equal(await phone.signIn(), "approved");
    const hash = await phone.post({ text: "From the new phone" });
    assert.ok((await ada.feed()).posts.some((post) => post.hash === hash && post.fid === ada.fid));
    assert.ok((await ada.passkeys())[0]!.used! >= now() - 60);
    const approval = await as(bob).keyApproval(toHex(phone.membership.networkKey.publicKey));
    assert.equal(approval.how, "passkey");
  });

  test("answers one request once, and only one this network gave out, for the device it was given for", async () => {
    const good = await answer(passkey);
    assert.equal((await send("/passkeys/signin", good)).status, 200);
    assert.equal((await send("/passkeys/signin", good)).status, 401, "the same answer again");

    const other = Ed25519Key.random();
    const turned = await answer(passkey);
    assert.equal((await send("/passkeys/signin", { ...turned, deviceKey: toHex(other.publicKey),
      deviceSignature: other.signText(deviceText(host(), other.publicKey, "x")) })).status, 401, "the answer turned to another device's key");
    assert.equal((await send("/passkeys/signin", { ...turned, deviceSignature: other.signText(deviceText(host(), other.publicKey, "x")) })).status, 401, "a device key its sender doesn't hold");

    const device = Ed25519Key.random();
    const made = { ...passkey.use({ origin: origin(), challenge: crypto.getRandomValues(new Uint8Array(36)) }), deviceKey: toHex(device.publicKey),
      deviceSignature: device.signText(deviceText(host(), device.publicKey, "x")) };
    assert.equal((await send("/passkeys/signin", made)).status, 401, "a challenge it made up");
    const forMaking = ((await (await send("/passkeys/options", undefined, ada.membership.token)).json()) as { challenge: string }).challenge;
    assert.equal((await send("/passkeys/signin", { ...passkey.use({ origin: origin(), challenge: from(forMaking) }), deviceKey: toHex(device.publicKey),
      deviceSignature: device.signText(deviceText(host(), device.publicKey, forMaking)) })).status, 401, "a challenge for making one");
  });

  test("is refused the same way whether it's unknown, from another site, or unchecked", async () => {
    const stranger = SoftPasskey.make({ rpId: "localhost", origin: origin(), challenge: new Uint8Array(36), userId: Uint8Array.of(1) }).passkey;
    const words = async (body: unknown) => {
      const response = await send("/passkeys/signin", body);
      return [response.status, ((await response.json()) as { message: string }).message];
    };
    const unknown = await words(await answer(stranger));
    assert.deepEqual(unknown, [401, "That passkey doesn't check out here."]);
    assert.deepEqual(await words(await answer(passkey, { origin: "https://evil.example" })), unknown);
    assert.deepEqual(await words(await answer(passkey, { flags: 0x01 })), unknown);
    const forged = await answer(passkey);
    assert.deepEqual(await words({ ...forged, signature: (await answer(stranger)).signature }), unknown);
  });

  test("can't be used to take a device that's someone else's", async () => {
    const theirs = as(bob).identity.device;
    assert.equal((await send("/passkeys/signin", await answer(passkey, {}, theirs))).status, 409);
    assert.equal(await as(bob).signIn(), "approved", "and bob's device is still bob's");
  });

  test("can only be made by its member, with their own request, once", async () => {
    const asked = (await (await send("/passkeys/options", undefined, ada.membership.token)).json()) as Record<string, any>;
    const { response } = SoftPasskey.make({ rpId: "localhost", origin: origin(), challenge: from(asked.challenge), userId: from(asked.user.id) });
    assert.equal((await send("/passkeys", response)).status, 401, "signed out");
    assert.equal((await send("/passkeys", response, as(bob).membership.token)).status, 401, "another member's request");
    assert.equal((await as(bob).passkeys()).length, 0);
    assert.equal((await send("/passkeys", response, ada.membership.token)).status, 201, "theirs, and bob's try didn't spend it");
    assert.equal((await send("/passkeys", response, ada.membership.token)).status, 401, "the same answer again");
    assert.equal((await ada.passkeys()).length, 2);
  });

  test("can't be made, or removed, by a browser a phone signed in", async () => {
    const chrome = Ed25519Key.random();
    assert.equal(await ada.approveBrowser(chrome.publicKey, "Chrome on Mac"), "approved");
    const session = await send("/session", { fid: ada.fid, networkKey: toHex(chrome.publicKey), ...signSession(ada.fid, host(), chrome) });
    const token = ((await session.json()) as { token: string }).token;
    assert.equal((await send("/passkeys/options", undefined, token)).status, 403);
    assert.equal((await send("/passkeys", { clientDataJSON: "AA", attestationObject: "AA" }, token)).status, 403);
    const [one] = await ada.passkeys();
    assert.equal((await send(`/passkeys/${one!.id}`, undefined, token, "DELETE")).status, 403);
    assert.equal((await send("/passkeys", undefined, token, "GET")).status, 200, "it can see them");
    assert.equal((await ada.passkeys()).length, 2);
  });

  test("goes when they remove it, and the devices it let in stay", async () => {
    const second = await ada.makePasskey();
    const phone = await NetworkClient.signInWithPasskey(host(), second);
    assert.equal(await phone.signIn(), "approved");
    const listed = await ada.passkeys();
    assert.equal(listed.length, 3);
    await rejects(as(bob).removePasskey(listed[0]!.id), 404);
    for (const one of listed) await ada.removePasskey(one.id);
    assert.deepEqual(await ada.passkeys(), []);
    await rejects(NetworkClient.signInWithPasskey(host(), second), 401);
    assert.ok((await phone.feed()).posts);
  });

  test("goes with the account, and doesn't come back if the person does", async () => {
    const eve = await NetworkClient.openAccount(host(), { invite: await invite(), username: "eve" });
    assert.equal(await eve.signIn(), "approved");
    const hers = await eve.makePasskey();
    await eve.leave();
    await rejects(NetworkClient.signInWithPasskey(host(), hers), 401);
    const back = await NetworkClient.openAccount(host(), { invite: await invite(), username: "eve" });
    assert.equal(await back.signIn(), "approved");
    await rejects(NetworkClient.signInWithPasskey(host(), hers), 401);
  });

  // The admin is never shut out by the limit (passkeys.ts); no test has an admin the network keeps yet.
  test("lets in ten devices, then no more", async () => {
    const fay = await NetworkClient.openAccount(host(), { invite: await invite(), username: "fay" });
    assert.equal(await fay.signIn(), "approved");
    const hers = await fay.makePasskey();
    for (let i = 0; i < 9; i++) await NetworkClient.signInWithPasskey(host(), hers);
    await rejects(NetworkClient.signInWithPasskey(host(), hers), 429);
  });
});

describe("a check's answer", () => {
  test("can't be turned to let a device in, nor a sign-in's to pass a check", async () => {
    const zoe = await NetworkClient.openAccount(host(), { invite: await invite(), username: "zoe" });
    assert.equal(await zoe.signIn(), "approved");
    const hers = await zoe.makePasskey();
    const token = zoe.membership.token;
    // A check's challenge, answered, sent to sign-in with a new device's key.
    const asked = (await (await send("/passkeys/check/options", undefined, token)).json()) as { challenge: string };
    const device = Ed25519Key.random();
    const turned = { ...hers.use({ origin: origin(), challenge: from(asked.challenge) }), deviceKey: toHex(device.publicKey), deviceSignature: device.signText(deviceText(host(), device.publicKey, asked.challenge)) };
    assert.equal((await send("/passkeys/signin", turned)).status, 401);
    // A sign-in's answer, sent to the check.
    const signIn = await answer(hers);
    const { deviceKey: _key, deviceSignature: _signature, ...assertion } = signIn;
    assert.equal((await send("/passkeys/check", assertion, token)).status, 401);
    assert.equal((await zoe.checkPasskey(hers)).id, (await zoe.passkeys())[0]!.id);
  });
});

describe("a passkey of a member from the start", () => {
  const tried = async (passkey: SoftPasskey) => {
    const response = await send("/passkeys/signin", await answer(passkey));
    return [response.status, ((await response.json()) as { code?: string }).code];
  };

  test("lets a new device in, whoever the member is", async () => {
    const passkey = await as(carol).makePasskey("iPhone");
    const phone = await NetworkClient.signInWithPasskey(host(), passkey);
    assert.equal(phone.fid, carol.fid);
    assert.equal(await phone.signIn(), "approved");
    assert.ok((await as(carol).feed()).posts, "the device that made it is as it was");
  });

  // Once it's gone the answer is the one for a passkey nobody here has.
  test("goes when the admin signs them out everywhere", async () => {
    const passkey = await as(bob).makePasskey();
    await as(alice).signOutMember(bob.fid);
    assert.deepEqual(await tried(passkey), [401, "passkey-refused"]);
  });
});
