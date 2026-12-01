import { linkText, unixTime } from "../../../src/protocol/approvals.ts";
import type { LinkAnswer } from "../../../src/protocol/api.ts";
import { toHex } from "../../../src/protocol/protobuf.ts";
import type { Api } from "./api.ts";
import { nonce, signText } from "./keys.ts";
import type { Key } from "./keys.ts";

/**
 * Signing in by scanning (docs/NETWORK.md, Browsers): this browser makes a key and shows its link as a
 * code. A member's iPhone opens the link and approves the key. The browser asks the network until it
 * hears whose key it now is, then signs in. No recovery phrase is involved.
 */

/** The link the code holds: the key, what this browser calls itself, when it was made, and an invite when joining. */
export function linkURL(origin: string, publicKey: Uint8Array, name: string, made: number, invite?: string): string {
  const query = new URLSearchParams({ name, t: String(made), ...(invite ? { invite } : {}) });
  return `${origin}/w/${toHex(publicKey)}?${query}`;
}

/** Asks the network whether a device has approved this key yet. Throws ApiError 404 (`not-linked`) until one has. */
export async function askLink(api: Api, host: string, key: Key, now?: Date): Promise<LinkAnswer> {
  const issued = unixTime(now);
  const body = { networkKey: toHex(key.publicKey), issued, nonce: nonce(), signature: "" };
  body.signature = await signText(key, linkText(host, key.publicKey, issued, body.nonce));
  return (await api.request<LinkAnswer>("POST", "/link", body)).data;
}
