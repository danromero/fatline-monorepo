import { toHex } from "../../../src/protocol/protobuf.ts";

/**
 * An Ed25519 key the browser holds. The private half can sign but can't be read out by any script,
 * this app's included, and IndexedDB keeps it that way across visits.
 */
export interface Key {
  pair: CryptoKeyPair;
  publicKey: Uint8Array;
}

export async function newKey(): Promise<Key> {
  const pair = (await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"])) as CryptoKeyPair;
  return { pair, publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)) };
}

const encoder = new TextEncoder();

/** The key's signature of `text`'s UTF-8 bytes, as hex, the way docs/NETWORK.md's approvals are signed. */
export async function signText(key: Key, text: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.sign("Ed25519", key.pair.privateKey, encoder.encode(text))));
}

/** 16 random bytes, as hex: a sign-in's nonce. */
export const nonce = () => toHex(crypto.getRandomValues(new Uint8Array(16)));
