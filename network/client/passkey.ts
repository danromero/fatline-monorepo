import { p256 } from "@noble/curves/nist.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { toBase64url } from "../src/protocol/webauthn.ts";

/**
 * A passkey kept in memory, for scripts and tests: it answers the way a phone's or a browser's does,
 * with no attestation. `flags`, `type`, `origin` and `rpId` can be bent to make an answer a network
 * should refuse.
 */

const encoder = new TextEncoder();

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A CBOR head for a small length: a major type and a count under 65,536. */
function head(major: number, length: number): Uint8Array {
  if (length < 24) return Uint8Array.of((major << 5) | length);
  if (length < 256) return Uint8Array.of((major << 5) | 24, length);
  return Uint8Array.of((major << 5) | 25, length >> 8, length & 0xff);
}
const text = (value: string) => concat(head(3, encoder.encode(value).length), encoder.encode(value));
const bytes = (value: Uint8Array) => concat(head(2, value.length), value);

/** User present, user verified, can sync, has synced. */
const USED = 0x01 | 0x04 | 0x08 | 0x10;
const HAS_CREDENTIAL = 0x40;

export interface Bend {
  flags?: number;
  type?: string;
  origin?: string;
  rpId?: string;
  crossOrigin?: boolean;
}

export interface PasskeyRequest {
  rpId: string;
  origin: string;
  challenge: Uint8Array;
}

export class SoftPasskey {
  readonly id = crypto.getRandomValues(new Uint8Array(16));
  readonly rpId: string;
  readonly userId: Uint8Array;
  readonly publicKey: Uint8Array;
  signCount = 0;
  private readonly secret = p256.utils.randomSecretKey();

  private constructor(rpId: string, userId: Uint8Array) {
    this.rpId = rpId;
    this.userId = userId;
    this.publicKey = p256.getPublicKey(this.secret, false);
  }

  private clientData(type: string, request: PasskeyRequest, bend: Bend) {
    return encoder.encode(JSON.stringify({
      type: bend.type ?? type, challenge: toBase64url(request.challenge), origin: bend.origin ?? request.origin, crossOrigin: bend.crossOrigin ?? false,
    }));
  }

  private authenticatorData(flags: number, bend: Bend, credential?: Uint8Array) {
    const count = Uint8Array.of(this.signCount >>> 24, (this.signCount >>> 16) & 0xff, (this.signCount >>> 8) & 0xff, this.signCount & 0xff);
    return concat(sha256(encoder.encode(bend.rpId ?? this.rpId)), Uint8Array.of(bend.flags ?? flags), count, credential ?? new Uint8Array());
  }

  /** A new passkey for `request.rpId`, and what a browser would send the network about it. */
  static make(request: PasskeyRequest & { userId: Uint8Array }, bend: Bend = {}) {
    const passkey = new SoftPasskey(request.rpId, request.userId);
    const x = passkey.publicKey.subarray(1, 33);
    const y = passkey.publicKey.subarray(33, 65);
    // COSE: kty 2 (EC2), alg -7 (ES256), crv 1 (P-256), x, y.
    const key = concat(head(5, 5), Uint8Array.of(0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21), bytes(x), Uint8Array.of(0x22), bytes(y));
    const credential = concat(new Uint8Array(16), Uint8Array.of(passkey.id.length >> 8, passkey.id.length & 0xff), passkey.id, key);
    const authData = passkey.authenticatorData(USED | HAS_CREDENTIAL, bend, credential);
    const attestationObject = concat(head(5, 3), text("fmt"), text("none"), text("attStmt"), head(5, 0), text("authData"), bytes(authData));
    return {
      passkey,
      response: {
        id: toBase64url(passkey.id),
        clientDataJSON: toBase64url(passkey.clientData("webauthn.create", request, bend)),
        attestationObject: toBase64url(attestationObject),
      },
    };
  }

  /** What a browser would send the network after this passkey signed for `request`. */
  use(request: Omit<PasskeyRequest, "rpId">, bend: Bend = {}) {
    const clientDataJSON = this.clientData("webauthn.get", { ...request, rpId: this.rpId }, bend);
    const authenticatorData = this.authenticatorData(USED, bend);
    const signature = p256.sign(concat(authenticatorData, sha256(clientDataJSON)), this.secret, { format: "der", lowS: false, prehash: true });
    return {
      id: toBase64url(this.id),
      clientDataJSON: toBase64url(clientDataJSON),
      authenticatorData: toBase64url(authenticatorData),
      signature: toBase64url(signature),
      userHandle: toBase64url(this.userId),
    };
  }
}
