import { WorkerEntrypoint } from "cloudflare:workers";
import { adminPages } from "./adminpages.ts";
import { formerHosts, settleAdmin, storiesOn, webOn } from "./env.ts";
import type { Context, Env, Viewer } from "./env.ts";
import { errorResponse, HttpError, notFound } from "./http.ts";
import { iconPath, serveIcon } from "./icon.ts";
import { MEDIA_ID, serve } from "./media.ts";
import type { Size } from "./media.ts";
import { markFeedback, queue } from "./queue.ts";
import type { MarkResult, Queue } from "./queue.ts";
import { ensureSchema } from "./schema.ts";
import { settings } from "./store.ts";

/**
 * For a console on the same Cloudflare account, such as admin.fatline.tech (docs/NETWORK.md, Console).
 * A named entrypoint is reached only through a service binding to it, never from the internet, and only
 * Workers on the account that deployed the network can bind it. So it serves the admin pages as the
 * admin with no sign-in of its own: the console signs its owner in, and checks every form's origin.
 */
export class Console extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Promise<Response> {
    return consoleFetch(this.env, request, (work) => this.ctx.waitUntil(work));
  }

  summary(options: { checkHub?: boolean } = {}): Promise<ConsoleSummary> {
    return consoleSummary(this.env, options, (work) => this.ctx.waitUntil(work));
  }

  /** What waits for the admin. Not `queue`, which names a Worker's queue handler. */
  waiting(options: { show?: string; errors?: number } = {}): Promise<Queue> {
    return consoleQueue(this.env, options, (work) => this.ctx.waitUntil(work));
  }

  /** A copy's status, note, tag, and the admin's one reply under its post (queue.ts, markFeedback). */
  markFeedback(post: string, change: { status?: string; note?: string; tag?: string; reply?: string }): Promise<MarkResult> {
    return consoleMarkFeedback(this.env, post, change, (work) => this.ctx.waitUntil(work));
  }
}

/** The context the console acts in, once the schema is ready and the admin is known. */
async function consoleContext(env: Env, host: string, waitUntil: (work: Promise<unknown>) => void): Promise<Context> {
  await ensureSchema(env.DB);
  const context: Context = { env, db: env.DB, host, formerHosts: formerHosts(env), now: Math.floor(Date.now() / 1000), adminFid: null, waitUntil };
  await settleAdmin(context);
  return context;
}

const hostOf = (env: Env, request: Request) => (env.NETWORK_HOST?.trim() || new URL(request.url).host).toLowerCase();

/** The admin, as the console acts. It has no network key, so it can't ask for a sign-in link. */
function operator(context: Context): Viewer {
  if (context.adminFid === null) throw new HttpError(403, "This network has no admin.");
  return { fid: context.adminFid, role: "admin", networkKey: "", browser: false };
}

/** The admin pages, the pictures they show, and the network's picture. Anything else is a 404. */
export async function consoleFetch(env: Env, request: Request, waitUntil: (work: Promise<unknown>) => void): Promise<Response> {
  const path = new URL(request.url).pathname;
  try {
    const context = await consoleContext(env, hostOf(env, request), waitUntil);
    if (/^\/admin(\/.*)?$/.test(path)) return await adminPages(context, request, path, operator(context));
    const media = /^\/media\/([^/]+)\/(display|thumb|original)$/.exec(path);
    if (media && MEDIA_ID.test(media[1]!) && request.method === "GET") return await serve(context, request, media[1]!, media[2] as Size);
    if (path === "/icon" && (request.method === "GET" || request.method === "HEAD")) return await serveIcon(env, request);
    throw notFound();
  } catch (error) {
    if (error instanceof HttpError) return errorResponse(error);
    console.error(error);
    return new Response("Something went wrong on the server.", { status: 500 });
  }
}

export interface ConsoleSummary {
  host: string;
  name: string;
  /** The network's picture, as a path on the network, or null. */
  icon: string | null;
  admin: { fid: number; username: string | null } | null;
  /**
   * `requests` is always 0, `settings.admitFollows` and `deploy.hub` and `hubKey` always false, `follows`
   * null and `hubStatus` "none": join requests and the Farcaster hub went with Farcaster. Kept so a console
   * that still shows them reads nothing wrong.
   */
  counts: { members: number; requests: number; reports: number; feedback: number; errors: number; posts: number; replies: number; invites: number };
  settings: { retention: string; screenshots: string; feedback: boolean; admitFollows: boolean };
  /** What's set when it's deployed. */
  deploy: { stories: boolean; web: boolean; minimumMac: string | null; hub: boolean; hubKey: boolean };
  follows: { count: number; pulled: number | null; complete: boolean } | null;
  hubStatus: "answers" | "fails" | "none" | "unchecked";
}

/** What a console's overview shows of this network: counts, settings, and what's set at deploy. Reads only. */
export async function consoleSummary(env: Env, _options: { checkHub?: boolean }, waitUntil: (work: Promise<unknown>) => void): Promise<ConsoleSummary> {
  const context = await consoleContext(env, env.NETWORK_HOST?.trim().toLowerCase() || "", waitUntil);
  const counts = await env.DB
    .prepare(`SELECT (SELECT COUNT(*) FROM members) AS members,
      0 AS requests,
      (SELECT COUNT(*) FROM reports WHERE resolved IS NULL) AS reports,
      (SELECT COUNT(*) FROM feedback WHERE status = 'new') AS feedback,
      (SELECT COUNT(*) FROM app_errors) AS errors,
      (SELECT COUNT(*) FROM posts WHERE parent IS NULL AND deleted IS NULL) AS posts,
      (SELECT COUNT(*) FROM posts WHERE parent IS NOT NULL) AS replies,
      (SELECT COUNT(*) FROM invites WHERE revoked IS NULL AND (expires IS NULL OR expires > ?1) AND (uses_left IS NULL OR uses_left > 0)) AS invites`)
    .bind(context.now)
    .first<ConsoleSummary["counts"]>();
  const current = await settings(context);
  const admin = context.adminFid === null ? null : {
    fid: context.adminFid,
    username: (await env.DB.prepare("SELECT username FROM members WHERE fid = ?").bind(context.adminFid).first<{ username: string | null }>())?.username ?? null,
  };
  return {
    host: context.host,
    name: current.name,
    icon: await iconPath(context),
    admin,
    counts: counts ?? { members: 0, requests: 0, reports: 0, feedback: 0, errors: 0, posts: 0, replies: 0, invites: 0 },
    settings: { retention: current.retention, screenshots: current.screenshots, feedback: current.feedback, admitFollows: false },
    deploy: {
      stories: storiesOn(env),
      web: webOn(env),
      minimumMac: env.MINIMUM_MAC_VERSION?.trim() || null,
      hub: false,
      hubKey: false,
    },
    follows: null,
    hubStatus: "none",
  };
}

/** What waits for the admin, for a console's agent: feedback (new by default) and the newest errors (queue.ts). Reads only. */
export async function consoleQueue(env: Env, options: { show?: string; errors?: number }, waitUntil: (work: Promise<unknown>) => void): Promise<Queue> {
  return queue(await consoleContext(env, env.NETWORK_HOST?.trim().toLowerCase() || "", waitUntil), options);
}

/** Marks a feedback copy's status, note or tag, or replies to it, as the Feedback tab's forms do. */
export async function consoleMarkFeedback(env: Env, post: string, change: { status?: unknown; note?: unknown; tag?: unknown; reply?: unknown }, waitUntil: (work: Promise<unknown>) => void): Promise<MarkResult> {
  return markFeedback(await consoleContext(env, env.NETWORK_HOST?.trim().toLowerCase() || "", waitUntil), post, change);
}
