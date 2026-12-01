import { INVITE_CODE, networkHost } from "../protocol/approvals.ts";
import { timingSafeEqual } from "./media.ts";
import type { LobbyHub } from "./lobby-hub.ts";

export interface Env {
  DB: D1Database;
  /**
   * A one-time code, 8 to 128 characters, that makes whoever opens an account with it first the admin
   * (`settings.admin_fid`), on a network nobody runs yet. Set it as a secret. After that, it lets nobody in.
   */
  ADMIN_CODE?: string;
  /** The host signatures name. Set it when the network has more than one address, such as a custom domain. */
  NETWORK_HOST?: string;
  /**
   * Addresses this network had before NETWORK_HOST, separated by commas, for a network that moved
   * (moved.ts). Each stays attached to the Worker: a browser there is sent to the same page on
   * NETWORK_HOST, an app is told where the network went, and links to posts written with the old
   * address still show as quotes. A join or a sign-in must still name NETWORK_HOST. Needs NETWORK_HOST.
   */
  FORMER_HOSTS?: string;
  REQUESTS?: RateLimit;
  MESSAGES?: RateLimit;
  JOINS?: RateLimit;
  /** Image links and the network's picture, by address. */
  PICTURES?: RateLimit;
  /** A member's reads, by FID. */
  READS?: RateLimit;
  /** Uploaded images and the sizes made from them. */
  MEDIA?: R2Bucket;
  /** Cloudflare's Images binding, which makes the smaller sizes. Without it, each size is the original. */
  IMAGES?: ImagesBinding;
  /** Where an invite link's page sends iPhones for the app. Without it, Fatline's public TestFlight link. */
  IPHONE_DOWNLOAD_URL?: string;
  /** Mac builds older than this, such as `0.4.0`, are asked to update instead of answered. Empty means any build. */
  MINIMUM_MAC_VERSION?: string;
  /** Signs image links. Without it, the network makes one and keeps it in its settings. */
  MEDIA_SECRET?: string;
  /**
   * App IDs, such as `ABCDE12345.com.example.fatline`, separated by commas, which may open this network's
   * post links themselves. With one, the network serves Apple's association file. Without it, links open the page.
   */
  APPLE_APP_ID?: string;
  /**
   * The relays this network sends notifications through, separated by commas. A device naming any
   * other is refused, so nobody can point the server at an address of their choosing. Without it,
   * `https://push.fatline.tech`. `none` sends no notifications.
   */
  PUSH_RELAYS?: string;
  /**
   * Experimental: `on` lets members post stories, a line or a picture that lasts a day (docs/NETWORK.md,
   * Stories). Anything else, or nothing, refuses them and answers 404 to their routes.
   */
  STORIES?: string;
  /** "on" opens the Lobby, a chat whose lines go after six hours (lobby.ts). Experimental: Labs in the iPhone app. */
  LOBBY?: string;
  /** The Lobby's live room (lobby-hub.ts). Without it, apps read the Lobby every few seconds instead. */
  LOBBY_HUB?: DurableObjectNamespace<LobbyHub>;
  /**
   * `off` drops the daily limit on a member's reads (daily.ts), for a network on Cloudflare's Workers Paid
   * plan, where D1 has no daily allowance to run out: reads then have only their limit a minute. Anything
   * else, or nothing, keeps it, since on the free plan one member could otherwise spend the account's
   * reads for the day and stop every network on it.
   */
  DAILY_READS?: string;
  /**
   * Experimental: `on` lets browsers sign in with a key a member's device approved (docs/NETWORK.md,
   * Browsers). Anything else, or nothing, answers 404 to POST /link and to `/w/` links.
   */
  WEB?: string;
  /**
   * With WEB=on: `off` keeps a post's link and an invite's link on their own pages on a computer, as
   * without the web app, so the app opens only at the network's address and its own pages. Anything
   * else, or nothing, opens those links in the web app too.
   */
  WEB_LINKS?: string;
  /**
   * Where this network's admin manages it from a computer, for a network that has such a place: a
   * console in front of its admin pages (docs/NETWORK.md, Console). An `https` address. With it,
   * `GET /network` tells the admin, and the web app's Settings has a Manage Network row that opens it.
   * It's only a link: whatever is there signs the admin in itself. Without it, the admin pages open
   * only from an app, since a browser's session is never the admin's.
   */
  ADMIN_URL?: string;
  /**
   * Where `GET /updates` reads what's new in the Fatline apps, for the web app's Activity and What's New.
   * Without it, https://fatline.tech/updates.json; "off" gives none.
   */
  UPDATES_URL?: string;
  /** The web app's built files (network/web, wrangler.jsonc's `assets`). Without them, WEB=on has no app to serve. */
  ASSETS?: Fetcher;
  /**
   * Local tests only, and only on this computer: "1" puts each answer's D1 rows and statements in
   * x-rows-read, x-rows-written, and x-sql, runs the hourly job at POST /__test/hourly?at=, and spends
   * a member's day but what's left at POST /__test/daily?fid=&kind=&left=.
   */
  COST_HEADERS?: string;
}

/** What every handler gets. */
export interface Context {
  env: Env;
  db: D1Database;
  /** The host signed text must name, as in docs/NETWORK.md. */
  host: string;
  /** FORMER_HOSTS: addresses the network had before `host`. Only links to posts are read with them. */
  formerHosts: string[];
  now: number;
  /** Who runs this network (`settings.admin_fid`), once `settleAdmin` has read it. */
  adminFid: number | null;
  /** Keeps work going after the answer is sent, like sending a notification. */
  waitUntil: (work: Promise<unknown>) => void;
  /** The rows this request's database work has read and written so far, when it's being charged for them. */
  usage?: import("./meter.ts").Usage;
}

export interface Viewer {
  fid: number;
  /** What this session may do: a browser's is a member's, whoever the person is. */
  role: "admin" | "member";
  networkKey: string;
  /** The session's key was approved with a name: a browser, not an app. */
  browser: boolean;
  /**
   * The asking app shows posts from FEEDBACK_FID, the admin's replies to feedback, which nobody signed:
   * its `Fatline-Features` header lists `feedback-replies`. Every other read leaves them out (posts.ts).
   */
  feedbackReplies?: boolean;
}

/** What an app says it can show, in `Fatline-Features`: a comma-separated list, any case. */
export function features(request: Request): Set<string> {
  return new Set((request.headers.get("fatline-features") ?? "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean));
}

/**
 * A member's role, from `settings.admin_fid` (settleAdmin): the account that claimed the network with
 * ADMIN_CODE, or the one an older deploy's ADMIN_FID named, which migration 43 recorded. The role stored
 * with a member is only what it was when they joined.
 */
export function roleOf(context: Context, fid: number): Viewer["role"] {
  return fid === context.adminFid ? "admin" : "member";
}

/** Whether this network takes stories (docs/NETWORK.md, Stories). */
export function storiesOn(env: Env): boolean {
  return env.STORIES === "on";
}

/** Whether this network has the Lobby (docs/NETWORK.md, Lobby). */
export function lobbyOn(env: Env): boolean {
  return env.LOBBY === "on";
}

/** Whether members' reads count against a daily limit: all but a network that sets DAILY_READS=off. */
export function dailyReadsOn(env: Env): boolean {
  return env.DAILY_READS?.trim().toLowerCase() !== "off";
}

/** Where the admin manages this network from a computer: ADMIN_URL when it's an `https` address, or null. */
export function adminURL(env: Env): string | null {
  const text = env.ADMIN_URL?.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Whether browsers can sign in to this network (docs/NETWORK.md, Browsers). */
export function webOn(env: Env): boolean {
  return env.WEB === "on";
}

/** Whether a post's link and an invite's link open in the web app on a computer (WEB_LINKS). */
export function webLinksOn(env: Env): boolean {
  return webOn(env) && env.WEB_LINKS?.trim().toLowerCase() !== "off";
}

/**
 * Who runs this network, `settings.admin_fid`, as this isolate last read it: undefined before the first
 * read. A claim is never undone, so once there is one, it's read once per isolate.
 */
let claimed: number | null | undefined;

/**
 * Fills in `context.adminFid` from `settings.admin_fid`: the claim ADMIN_CODE made, or the admin an
 * older deploy's ADMIN_FID named (migration 43). Until there's one, each request reads one row while
 * ADMIN_CODE is set, so a claim counts everywhere at once. Needs the schema ready.
 */
export async function settleAdmin(context: Context): Promise<void> {
  if (context.adminFid !== null) return;
  if (claimed === undefined || (claimed === null && adminCode(context.env))) {
    const row = await context.env.DB.prepare("SELECT value FROM settings WHERE key = 'admin_fid'").first<{ value: string }>();
    const value = Number(row?.value ?? "");
    claimed = Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  context.adminFid = claimed;
}

/** ADMIN_CODE, when it's one an invite could be: 8 to 128 of the characters codes use. */
function adminCode(env: Env): string | null {
  const code = env.ADMIN_CODE?.trim() ?? "";
  return code.length >= 8 && INVITE_CODE.test(code) ? code : null;
}

/** Whether `code` is this network's admin code, and nobody has claimed the network with it yet. */
export function isAdminCode(context: Context, code: string): boolean {
  const expected = adminCode(context.env);
  return context.adminFid === null && expected !== null && timingSafeEqual(code, expected);
}

export function hostFor(env: Env, request: Request): string {
  return (env.NETWORK_HOST?.trim() || new URL(request.url).host).toLowerCase();
}

/**
 * FORMER_HOSTS as hosts, lowercase, once each. Empty without NETWORK_HOST, since a network that takes
 * its name from each request has no one address to have moved to. Anything that isn't a host, and
 * NETWORK_HOST itself, is left out.
 */
export function formerHosts(env: Env): string[] {
  const current = networkHost(env.NETWORK_HOST ?? "");
  if (!current) return [];
  const hosts = (env.FORMER_HOSTS ?? "").split(",").map((item) => (item.trim() ? networkHost(item) : null));
  return [...new Set(hosts.filter((host): host is string => host !== null && host !== current))];
}

/** Every address a link to one of this network's posts may have: its own, then the ones it had before. */
export const postLinkHosts = (context: Context): string[] => [context.host, ...context.formerHosts];
