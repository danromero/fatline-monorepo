import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { Context } from "./env.ts";
import { linkSecret } from "./media.ts";

/**
 * A 16-byte MAC under the network's own secret (media.ts), over `words`, which say what it's for,
 * this network's host, and `body`. It lets the network recognise something it handed out, a passkey
 * challenge or a ticket, without keeping it.
 */
export async function seal(context: Context, words: string, body: Uint8Array): Promise<Uint8Array> {
  const head = new TextEncoder().encode(`Fatline ${words}\n${context.host}\n`);
  return hmac.create(sha256, await linkSecret(context)).update(head).update(body).digest().subarray(0, 16);
}

/** Whether two byte strings are the same, in time that doesn't depend on where they differ. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index]! ^ b[index]!;
  return difference === 0;
}
