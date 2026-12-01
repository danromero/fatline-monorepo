import { p256 } from "@noble/curves/nist.js";
import { sha256 } from "@noble/hashes/sha2.js";

/**
 * Passkeys, as much of WebAuthn as a network needs (design/relaunch-plan.md, A1): checking the
 * passkey a browser or phone just made, and checking that someone used one. Only ES256 keys, which is
 * what phones, computers and password managers make, and no attestation: a network doesn't care who
 * built the authenticator, only that the same key comes back.
 *
 * Nothing here reads a clock, a database or the network, so the server and the tests share it.
 */

export class PasskeyError extends Error {}

const fail = (why: string): never => {
  throw new PasskeyError(why);
};

/** Flags in authenticator data. */
const USER_PRESENT = 0x01;
const USER_VERIFIED = 0x04;
const BACKUP_ELIGIBLE = 0x08;
const BACKED_UP = 0x10;
const HAS_CREDENTIAL = 0x40;

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

export function toBase64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index]);

type Cbor = number | string | boolean | null | Uint8Array | Cbor[] | Map<number | string, Cbor>;

/**
 * The CBOR value at `at`, and where it ends. Only what authenticators send: whole numbers that fit a
 * double, byte and text strings, arrays, maps with number or text keys, true, false and null, each
 * with its length stated. Anything else, or anything nested deeper than `depth`, is refused.
 */
function readCbor(bytes: Uint8Array, at: number, depth = 4): { value: Cbor; end: number } {
  if (at >= bytes.length) fail("The passkey's data is cut short.");
  const head = bytes[at]!;
  const major = head >> 5;
  const info = head & 0x1f;
  let length = info;
  let next = at + 1;
  if (info >= 24) {
    const size = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : 0;
    if (size === 0 || next + size > bytes.length) fail("The passkey's data isn't in a form this network reads.");
    length = 0;
    for (let i = 0; i < size; i++) length = length * 256 + bytes[next + i]!;
    next += size;
  }
  switch (major) {
    case 0: return { value: length, end: next };
    case 1: return { value: -1 - length, end: next };
    case 2:
    case 3: {
      if (next + length > bytes.length) fail("The passkey's data is cut short.");
      const slice = bytes.subarray(next, next + length);
      let value: Cbor = slice;
      if (major === 3) {
        try {
          value = decoder.decode(slice);
        } catch {
          fail("The passkey's data isn't in a form this network reads.");
        }
      }
      return { value, end: next + length };
    }
    case 4:
    case 5: {
      if (depth === 0 || length > 64) fail("The passkey's data isn't in a form this network reads.");
      const list: Cbor[] = [];
      const map = new Map<number | string, Cbor>();
      for (let i = 0; i < length; i++) {
        const first = readCbor(bytes, next, depth - 1);
        next = first.end;
        if (major === 4) {
          list.push(first.value);
          continue;
        }
        if (typeof first.value !== "number" && typeof first.value !== "string") fail("The passkey's data isn't in a form this network reads.");
        const second = readCbor(bytes, next, depth - 1);
        next = second.end;
        map.set(first.value as number | string, second.value);
      }
      return { value: major === 4 ? list : map, end: next };
    }
    default:
      if (major === 7 && info === 20) return { value: false, end: next };
      if (major === 7 && info === 21) return { value: true, end: next };
      if (major === 7 && info === 22) return { value: null, end: next };
      return fail("The passkey's data isn't in a form this network reads.");
  }
}

interface AuthenticatorData {
  rpIdHash: Uint8Array;
  flags: number;
  signCount: number;
  /** Only when a passkey was just made. */
  credential?: { id: Uint8Array; publicKey: Uint8Array };
}

function readAuthenticatorData(bytes: Uint8Array): AuthenticatorData {
  if (bytes.length < 37) fail("The passkey's data is cut short.");
  const data: AuthenticatorData = {
    rpIdHash: bytes.subarray(0, 32),
    flags: bytes[32]!,
    signCount: ((bytes[33]! << 24) | (bytes[34]! << 16) | (bytes[35]! << 8) | bytes[36]!) >>> 0,
  };
  if (data.flags & HAS_CREDENTIAL) {
    if (bytes.length < 55) fail("The passkey's data is cut short.");
    const idLength = (bytes[53]! << 8) | bytes[54]!;
    if (idLength === 0 || idLength > 1023 || 55 + idLength > bytes.length) fail("The passkey's ID isn't in a form this network reads.");
    const id = bytes.subarray(55, 55 + idLength);
    const key = readCbor(bytes, 55 + idLength).value;
    if (!(key instanceof Map)) return fail("The passkey's key isn't in a form this network reads.");
    // COSE: an elliptic curve key (kty 2), for ES256 (alg -7), on P-256 (crv 1), with x and y.
    const x = key.get(-2);
    const y = key.get(-3);
    if (key.get(1) !== 2 || key.get(3) !== -7 || key.get(-1) !== 1 || !(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) {
      return fail("This network takes passkeys that sign with ES256, as phones and computers make.");
    }
    data.credential = { id, publicKey: concat(Uint8Array.of(4), x, y) };
  }
  return data;
}

/** The challenge a browser's client data carries, so the server can tell whether it's one it gave out, or null. */
export function challengeIn(clientDataJSON: Uint8Array): Uint8Array | null {
  try {
    const text: unknown = (JSON.parse(decoder.decode(clientDataJSON)) as { challenge?: unknown }).challenge;
    if (typeof text !== "string" || !/^[A-Za-z0-9_-]{1,512}$/.test(text)) return null;
    return Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

/** What the browser or the phone says it did: this kind of request, for this challenge, on this origin's own page. */
function checkClientData(clientDataJSON: Uint8Array, type: "webauthn.create" | "webauthn.get", expected: Expected) {
  let parsed: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    parsed = JSON.parse(decoder.decode(clientDataJSON)) as typeof parsed;
  } catch {
    return fail("The passkey's answer isn't in a form this network reads.");
  }
  if (parsed === null || typeof parsed !== "object") return fail("The passkey's answer isn't in a form this network reads.");
  if (parsed.type !== type) fail("That passkey answer is for something else.");
  if (parsed.challenge !== toBase64url(expected.challenge)) fail("That passkey answer is for another request.");
  if (parsed.origin !== expected.origin) fail("That passkey answer came from another site.");
  if (parsed.crossOrigin === true) fail("That passkey answer came from inside another site.");
}

function checkAuthenticatorData(data: AuthenticatorData, expected: Expected) {
  if (!same(data.rpIdHash, sha256(new TextEncoder().encode(expected.rpId)))) fail("That passkey belongs to another site.");
  if (!(data.flags & USER_PRESENT)) fail("The passkey wasn't used by a person.");
  // Face ID, a fingerprint or the device's passcode: a passkey is the only thing asked for, so it must be the person's.
  if (!(data.flags & USER_VERIFIED)) fail("The passkey needs Face ID, Touch ID or your device's passcode.");
}

export interface Expected {
  /** The bytes the server gave out. */
  challenge: Uint8Array;
  /** The network's origin, such as `https://friends.example.com`. */
  origin: string;
  /** The network's host name, with no port. */
  rpId: string;
}

export interface MadePasskey {
  id: Uint8Array;
  /** The P-256 public key, uncompressed: 65 bytes. */
  publicKey: Uint8Array;
  signCount: number;
  /** Whether the passkey can sync to the person's other devices, and whether it has. */
  synced: boolean;
}

/** Checks a passkey that was just made, and gives what to keep of it. Throws `PasskeyError` with why not. */
export function verifyMadePasskey(response: { clientDataJSON: Uint8Array; attestationObject: Uint8Array }, expected: Expected): MadePasskey {
  checkClientData(response.clientDataJSON, "webauthn.create", expected);
  const attestation = readCbor(response.attestationObject, 0).value;
  const authData = attestation instanceof Map ? attestation.get("authData") : undefined;
  if (!(authData instanceof Uint8Array)) return fail("The passkey's data isn't in a form this network reads.");
  const data = readAuthenticatorData(authData);
  checkAuthenticatorData(data, expected);
  if (!data.credential) return fail("That answer has no passkey in it.");
  return {
    id: data.credential.id, publicKey: data.credential.publicKey, signCount: data.signCount,
    synced: (data.flags & BACKUP_ELIGIBLE) !== 0 && (data.flags & BACKED_UP) !== 0,
  };
}

/** Checks that the passkey with `publicKey` signed for this request. Gives its counter. Throws `PasskeyError` with why not. */
export function verifyUsedPasskey(
  response: { clientDataJSON: Uint8Array; authenticatorData: Uint8Array; signature: Uint8Array }, publicKey: Uint8Array, expected: Expected,
): { signCount: number } {
  checkClientData(response.clientDataJSON, "webauthn.get", expected);
  const data = readAuthenticatorData(response.authenticatorData);
  checkAuthenticatorData(data, expected);
  let good = false;
  try {
    // Authenticators sign with either half of the curve, so high-S signatures are as good as low.
    good = p256.verify(response.signature, concat(response.authenticatorData, sha256(response.clientDataJSON)), publicKey, { format: "der", lowS: false, prehash: true });
  } catch {
    good = false;
  }
  if (!good) fail("That passkey's signature doesn't check out.");
  return { signCount: data.signCount };
}
