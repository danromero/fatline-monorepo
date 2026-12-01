import { appOf } from "./appversion.ts";
import type { App } from "./appversion.ts";
import type { Context } from "./env.ts";
import { HttpError } from "./http.ts";
import { leftValue, settings } from "./store.ts";

/**
 * Leaving Farcaster (docs/NETWORK.md, Leaving Farcaster; design/left-farcaster-plan.md). Every member
 * who came with Farcaster became an account the network keeps: their number, name, picture, device keys
 * and posts stayed, and passkeys and welcome-back links let their devices in. Networks did it with Leave
 * Farcaster on the admin pages until December 2026; migration 44 does it for any network still on
 * Farcaster when this server first runs. From then `GET /` and `GET /network` say `leftFarcaster`, and
 * apps take the network's word for every member's keys. One way: nothing undoes it, and apps that have
 * seen it keep it. A network that never had Farcaster members never says it.
 */

/** What this Worker last read of `left_farcaster`, by database, so `GET /` and the gate cost no read a request. */
const kept = new WeakMap<object, { value: number | null; at: number }>();
/** How long a "not yet" is kept. A time is kept for good, since it never goes back. */
const KEEP_SECONDS = 60;

/** When the network left Farcaster, or null while it hasn't, read at most once a minute per Worker. */
export async function leftFarcaster(context: Context): Promise<number | null> {
  const key = context.env.DB as object;
  const hit = kept.get(key);
  if (hit && (hit.value !== null || Math.abs(context.now - hit.at) < KEEP_SECONDS)) return hit.value;
  const row = await context.env.DB.prepare("SELECT value FROM settings WHERE key = 'left_farcaster'").first<{ value: string }>();
  const value = leftValue(row?.value);
  kept.set(key, { value, at: context.now });
  return value;
}

/**
 * The app a request names, when it can't show a network that left Farcaster: an iPhone build that
 * doesn't say `left-farcaster` would check members against Optimism and hide every post from a device a
 * passkey let in, and no Mac build will know. Null for anything else, or before the network left.
 */
export async function cantShowLeft(context: Context, request: Request): Promise<Exclude<App, "iphone"> | null> {
  const app = appOf(request);
  if (app === null || app === "iphone") return null;
  return (await leftFarcaster(context)) === null ? null : app;
}

/** The 426 such an app gets, naming the network, which takes a read. Builds show its text. */
export async function leftUpdateRequired(context: Context, app: Exclude<App, "iphone">): Promise<HttpError> {
  const { name } = await settings(context);
  return new HttpError(426, app === "mac"
    ? `Fatline for Mac has ended. Use ${name} on the web at ${context.host}.`
    : `Update Fatline to keep using ${name}.`);
}
