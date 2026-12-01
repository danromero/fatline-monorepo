import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { SoftPasskey } from "../client/passkey.ts";
import type { Bend } from "../client/passkey.ts";
import { challengeIn, PasskeyError, verifyMadePasskey, verifyUsedPasskey } from "../src/protocol/webauthn.ts";

/** Passkeys on their own: what a network takes from a browser's answer, and what it refuses. No server here. */

const RP = "friends.example.com";
const ORIGIN = `https://${RP}`;
const from = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const challenge = () => crypto.getRandomValues(new Uint8Array(36));

function make(bend: Bend = {}, expected: { challenge?: Uint8Array; origin?: string; rpId?: string } = {}) {
  const given = challenge();
  const { passkey, response } = SoftPasskey.make({ rpId: RP, origin: ORIGIN, challenge: given, userId: Uint8Array.of(1, 2, 3) }, bend);
  const check = () => verifyMadePasskey({ clientDataJSON: from(response.clientDataJSON), attestationObject: from(response.attestationObject) },
    { challenge: expected.challenge ?? given, origin: expected.origin ?? ORIGIN, rpId: expected.rpId ?? RP });
  return { passkey, response, check, given };
}

function use(passkey: SoftPasskey, bend: Bend = {}, expected: { challenge?: Uint8Array; origin?: string; rpId?: string; publicKey?: Uint8Array } = {}) {
  const given = challenge();
  const response = passkey.use({ origin: ORIGIN, challenge: given }, bend);
  return () => verifyUsedPasskey(
    { clientDataJSON: from(response.clientDataJSON), authenticatorData: from(response.authenticatorData), signature: from(response.signature) },
    expected.publicKey ?? passkey.publicKey, { challenge: expected.challenge ?? given, origin: expected.origin ?? ORIGIN, rpId: expected.rpId ?? RP });
}

const refused = (run: () => unknown, why: RegExp) => assert.throws(run, (error) => error instanceof PasskeyError && why.test(error.message), String(why));

describe("a passkey that was just made", () => {
  test("gives its ID, its key, and whether it syncs", () => {
    const { passkey, check } = make();
    const made = check();
    assert.deepEqual(made.id, passkey.id);
    assert.deepEqual(made.publicKey, passkey.publicKey);
    assert.equal(made.publicKey.length, 65);
    assert.equal(made.signCount, 0);
    assert.equal(made.synced, true);
    assert.equal(make({ flags: 0x01 | 0x04 | 0x40 }).check().synced, false);
  });

  test("is refused for another request, site or kind of answer", () => {
    refused(make({}, { challenge: challenge() }).check, /another request/);
    refused(make({ origin: "https://evil.example" }).check, /another site/);
    refused(make({}, { origin: "https://elsewhere.example" }).check, /another site/);
    refused(make({ rpId: "evil.example" }).check, /belongs to another site/);
    refused(make({ type: "webauthn.get" }).check, /something else/);
    refused(make({ crossOrigin: true }).check, /inside another site/);
  });

  test("is refused when nobody was there, or nobody was checked", () => {
    refused(make({ flags: 0x04 | 0x40 }).check, /wasn't used by a person/);
    refused(make({ flags: 0x01 | 0x40 }).check, /Face ID/);
    refused(make({ flags: 0x01 | 0x04 }).check, /no passkey in it/);
  });

  test("is refused when its data is cut short or isn't data", () => {
    const { response, given } = make();
    const expected = { challenge: given, origin: ORIGIN, rpId: RP };
    const whole = from(response.attestationObject);
    for (const length of [0, 1, 20, whole.length - 40, whole.length - 1]) {
      assert.throws(() => verifyMadePasskey({ clientDataJSON: from(response.clientDataJSON), attestationObject: whole.subarray(0, length) }, expected), PasskeyError, String(length));
    }
    assert.throws(() => verifyMadePasskey({ clientDataJSON: new TextEncoder().encode("not json"), attestationObject: whole }, expected), PasskeyError);
    assert.throws(() => verifyMadePasskey({ clientDataJSON: from(response.clientDataJSON), attestationObject: Uint8Array.of(0x9f, 0xff) }, expected), PasskeyError);
  });
});

describe("a passkey that was used", () => {
  test("checks out against the key it was made with, each time", () => {
    const { passkey } = make();
    assert.deepEqual(use(passkey)(), { signCount: 0 });
    passkey.signCount = 7;
    assert.deepEqual(use(passkey)(), { signCount: 7 });
  });

  test("is refused against another passkey's key", () => {
    const { passkey } = make();
    const other = make().passkey;
    refused(use(passkey, {}, { publicKey: other.publicKey }), /signature doesn't check out/);
    refused(use(passkey, {}, { publicKey: new Uint8Array(65) }), /signature doesn't check out/);
  });

  test("is refused for another request, site or kind of answer", () => {
    const { passkey } = make();
    refused(use(passkey, {}, { challenge: challenge() }), /another request/);
    refused(use(passkey, { origin: "https://evil.example" }), /another site/);
    refused(use(passkey, { rpId: "evil.example" }), /belongs to another site/);
    refused(use(passkey, { type: "webauthn.create" }), /something else/);
    refused(use(passkey, { flags: 0x01 }), /Face ID/);
    refused(use(passkey, { flags: 0x04 }), /wasn't used by a person/);
  });

  test("is refused when anything it signed was changed after", () => {
    const { passkey } = make();
    const given = challenge();
    const response = passkey.use({ origin: ORIGIN, challenge: given });
    const expected = { challenge: given, origin: ORIGIN, rpId: RP };
    const parts = { clientDataJSON: from(response.clientDataJSON), authenticatorData: from(response.authenticatorData), signature: from(response.signature) };
    assert.deepEqual(verifyUsedPasskey(parts, passkey.publicKey, expected), { signCount: 0 });
    const counted = parts.authenticatorData.slice();
    counted[36] = 9;
    refused(() => verifyUsedPasskey({ ...parts, authenticatorData: counted }, passkey.publicKey, expected), /signature doesn't check out/);
    const spaced = new TextEncoder().encode(new TextDecoder().decode(parts.clientDataJSON) + " ");
    refused(() => verifyUsedPasskey({ ...parts, clientDataJSON: spaced }, passkey.publicKey, expected), /signature doesn't check out/);
    refused(() => verifyUsedPasskey({ ...parts, signature: parts.signature.subarray(0, 20) }, passkey.publicKey, expected), /signature doesn't check out/);
  });
});

describe("the challenge in a browser's answer", () => {
  test("comes out as the bytes that went in, or null", () => {
    const { response, given } = make();
    assert.deepEqual(challengeIn(from(response.clientDataJSON)), given);
    assert.equal(challengeIn(new TextEncoder().encode("{}")), null);
    assert.equal(challengeIn(new TextEncoder().encode('{"challenge":"not base64!"}')), null);
    assert.equal(challengeIn(new TextEncoder().encode("nonsense")), null);
  });
});
