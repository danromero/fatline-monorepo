import { sessionText, unixTime } from "../../../src/protocol/approvals.ts";
import type { Session, SessionRequest } from "../../../src/protocol/api.ts";
import { toHex } from "../../../src/protocol/protobuf.ts";
import { ApiError } from "./api.ts";
import type { Api } from "./api.ts";
import { nonce, signText } from "./keys.ts";
import type { Key } from "./keys.ts";
import type { Store } from "./store.ts";

/**
 * This browser's place on the network: its network key, and whose account it is. Signed in by a
 * phone's scan, it has no device key of its own: the iPhone that approved it vouches for it. Let in by
 * an invite or a passkey, it holds a device key for this network alone too, which approved its network
 * key. The recovery phrase is never part of signing a browser in.
 */
export interface Identity {
  fid: number;
  host: string;
  network: Key;
  device?: Key;
}

export type Standing = "approved" | "pending" | "refused";

/** What a browser calls itself, for the member's list of signed-in browsers: "Chrome on Mac". */
export function browserName(agent: string): string {
  const browser = /Edg\//.test(agent) ? "Edge" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "A browser";
  const system = /Macintosh/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : /CrOS/.test(agent) ? "Chromebook" : /Linux/.test(agent) ? "Linux" : "";
  return system ? `${browser} on ${system}` : browser;
}

/** Signs in with the network key, and keeps the session. "pending" while the admin hasn't decided. */
export async function openSession(api: Api, store: Store, identity: Identity, now?: Date): Promise<Standing> {
  const issued = unixTime(now);
  const body: SessionRequest = { fid: identity.fid, networkKey: toHex(identity.network.publicKey), issued, nonce: nonce(), signature: "" };
  body.signature = await signText(identity.network, sessionText(identity.host, identity.fid, issued, body.nonce));
  try {
    const answer = await api.request<Session>("POST", "/session", body);
    if (answer.status === 202) return "pending";
    api.token = answer.data.token;
    await store.set("session", answer.data);
    return "approved";
  } catch (error) {
    // Only the network's own refusal: a page in front of it can answer 403 too.
    if (error instanceof ApiError && error.status === 403 && error.code === "refused") return "refused";
    throw error;
  }
}
