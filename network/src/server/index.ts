import * as admin from "./admin.ts";
import { adminLink, adminPages } from "./adminpages.ts";
import { dailyReadsOn, features, formerHosts, hostFor, settleAdmin, webLinksOn, webOn } from "./env.ts";
import { movedAnswer } from "./moved.ts";
import { openAccount } from "./accounts.ts";
import * as passkeys from "./passkeys.ts";
import * as welcomeBack from "./welcomeback.ts";
import { usernameCheck } from "./usernames.ts";
import type { Context, Env, Viewer } from "./env.ts";
import { base64, errorResponse, HttpError, json, notFound } from "./http.ts";
import { endKey, endSession, join, link, myKeys, session, viewer as signedIn } from "./join.ts";
import * as members from "./members.ts";
import { submit } from "./messages.ts";
import { MEDIA_ID, serve, setPreviews, upload } from "./media.ts";
import type { Size } from "./media.ts";
import { activity, feed, thread } from "./posts.ts";
import { likers } from "./likers.ts";
import { removePush, setPush, setSeen, testPush } from "./push.ts";
import { hourly } from "./scheduled.ts";
import * as stories from "./stories.ts";
import { ensureSchema } from "./schema.ts";
import { reportError } from "./errors.ts";
import * as lobby from "./lobby.ts";
import { fontResponse } from "./invite.ts";
import { invitePage } from "./invitelink.ts";
import { serveIcon } from "./icon.ts";
import { appSiteAssociation, backPage, browserPage, openPage } from "./links.ts";
import { tooOld, updateRequired } from "./appversion.ts";
import { cantShowLeft, leftFarcaster, leftUpdateRequired } from "./leaving.ts";
import { phonePage, webFile, webPage, webReady, webWorker } from "./web.ts";
import { insecure, secured } from "./transport.ts";
import { addressBlock } from "./hosts.ts";
import { checkDaily, countDaily, countRead, DAILY, FREE_READ } from "./daily.ts";
import { meter } from "./meter.ts";
import { consoleFetch, consoleMarkFeedback, consoleQueue, consoleSummary } from "./console.ts";
import { updates } from "./updates.ts";

export { Console } from "./console.ts";
export { LobbyHub } from "./lobby-hub.ts";
import type { Usage } from "./meter.ts";

type Handler = (context: Context, request: Request, match: string[], viewer: Viewer) => Promise<Response> | Response;

/**
 * An API route, and the rules `api` applies around its handler. Every signed-in route is limited by
 * address before its token is looked up, then by member, and reads by READS too. The rest is declared
 * here, so a route's rules are read in one line and nothing in `api` looks at a path. Nothing here moves
 * the feed version: triggers do, with every change feeds show (migrations.ts).
 */
type Route = {
  method: string;
  path: RegExp;
  handler: Handler;
} & (
  | {
      who: "anyone";
      /**
       * Its limit a minute by address: JOINS for what could be guessed, REQUESTS for what a waiting
       * browser asks every few seconds, or none for what reads nothing.
       */
      limit: "JOINS" | "REQUESTS" | "none";
    }
  | {
      /** A signed-in "member", or the "admin". */
      who: "member" | "admin";
      /** A second limit a minute by member, for posting and uploads. */
      limit?: "MESSAGES";
      /**
       * How a member's request counts against the day, when not by default: changes by the rows they
       * write, and reads by the rows they read past FREE_READ. "free" never counts: signing out and
       * leaving, so a stolen device that spent the day's budget can't keep its owner from them. "own" is
       * counted by its handler, as messages are, which lets deletes through.
       */
      daily?: "free" | "own";
    }
);

const HASH = "(0x[0-9a-fA-F]{40})";
const KEY = "(0x[0-9a-fA-F]{64})";
const FID = "(\\d{1,16})";

const routes: Route[] = [
  // `accounts` and `passkeys` are always true now; apps from build 37 and the web app read them to offer
  // a passkey and not a recovery phrase. `leftFarcaster` once a network that had Farcaster members left
  // it (leaving.ts), read at most once a minute, so asking stays free.
  { method: "GET", path: /^\/$/, who: "anyone", limit: "none", handler: async (c) => {
    const left = await leftFarcaster(c);
    return json({ fatline: "network", version: 1, accounts: true, passkeys: true, ...(left !== null ? { leftFarcaster: left } : {}) });
  } },
  { method: "GET", path: /^\/invites\/([^/]{1,200})$/, who: "anyone", limit: "JOINS", handler: (c, _r, m) => members.invite(c, m[1]!) },
  // Accounts the network keeps, and passkeys, the only ways in.
  // A name's free or taken, for someone holding a good invite; then the account, opened with that invite.
  // Asked with every letter typed, by someone a good invite already answered, so it has the wider limit.
  { method: "GET", path: /^\/usernames\/([^/]{1,200})$/, who: "anyone", limit: "REQUESTS", handler: (c, r, m) => usernameCheck(c, r, m[1]!) },
  { method: "POST", path: /^\/accounts$/, who: "anyone", limit: "JOINS", handler: (c, r) => openAccount(c, r) },
  // Passkeys: a member makes one signed in; a new device uses one to be let in, then joins as ever.
  { method: "POST", path: /^\/passkeys\/signin\/options$/, who: "anyone", limit: "REQUESTS", handler: (c, r) => passkeys.useOptions(c, r) },
  { method: "POST", path: /^\/passkeys\/signin$/, who: "anyone", limit: "JOINS", handler: (c, r) => passkeys.useForDevice(c, r) },
  { method: "POST", path: /^\/passkeys\/options$/, who: "member", handler: (c, _r, _m, v) => passkeys.makeOptions(c, v) },
  { method: "POST", path: /^\/passkeys$/, who: "member", handler: (c, r, _m, v) => passkeys.addPasskey(c, v, r) },
  { method: "GET", path: /^\/passkeys$/, who: "member", handler: (c, _r, _m, v) => passkeys.myPasskeys(c, v) },
  { method: "POST", path: /^\/passkeys\/check\/options$/, who: "member", handler: (c, _r, _m, v) => passkeys.checkOptions(c, v) },
  { method: "POST", path: /^\/passkeys\/check$/, who: "member", handler: (c, r, _m, v) => passkeys.checkPasskey(c, v, r) },
  { method: "DELETE", path: /^\/passkeys\/([A-Za-z0-9_-]{1,1400})$/, who: "member", daily: "free", handler: (c, _r, m, v) => passkeys.removePasskey(c, v, m[1]!) },
  // A welcome-back link: the admin makes one for a member, and whoever opens it first is let in as them.
  { method: "POST", path: /^\/welcome-back$/, who: "anyone", limit: "JOINS", handler: (c, r) => welcomeBack.open(c, r) },
  { method: "POST", path: new RegExp(`^/admin/members/${FID}/welcome-back$`), who: "admin", handler: (c, r, m, v) => welcomeBack.make(c, v, m[1]!, r) },
  { method: "POST", path: /^\/join$/, who: "anyone", limit: "JOINS", handler: (c, r) => join(c, r) },
  { method: "POST", path: /^\/session$/, who: "anyone", limit: "JOINS", handler: (c, r) => session(c, r) },
  { method: "DELETE", path: /^\/session$/, who: "member", daily: "free", handler: (c, r, _m, v) => endSession(c, r, v) },
  // A browser waiting to be approved asks every few seconds, so it has the wider limit. 404 without WEB=on.
  { method: "POST", path: /^\/link$/, who: "anyone", limit: "REQUESTS", handler: (c, r) => link(c, r) },

  { method: "GET", path: /^\/network$/, who: "member", handler: (c, r, _m, v) => members.network(c, v, r) },
  { method: "GET", path: /^\/feed$/, who: "member", handler: (c, r, _m, v) => feed(c, v, r) },
  { method: "GET", path: new RegExp(`^/posts/${HASH}$`), who: "member", handler: (c, r, m, v) => thread(c, v, m[1]!.toLowerCase(), r) },
  { method: "POST", path: /^\/messages$/, who: "member", limit: "MESSAGES", daily: "own", handler: (c, r, _m, v) => submit(c, v, r) },
  { method: "GET", path: new RegExp(`^/posts/${HASH}/likes$`), who: "member", handler: (c, r, m, v) => likers(c, v, m[1]!.toLowerCase(), r) },
  { method: "PUT", path: new RegExp(`^/posts/${HASH}/previews$`), who: "member", limit: "MESSAGES", handler: (c, r, m, v) => setPreviews(c, v, m[1]!.toLowerCase(), r) },
  { method: "POST", path: /^\/media$/, who: "member", limit: "MESSAGES", handler: (c, r, _m, v) => upload(c, v, r) },
  { method: "GET", path: /^\/activity$/, who: "member", handler: (c, r, _m, v) => activity(c, v, r) },
  { method: "GET", path: /^\/stories$/, who: "member", handler: (c, r, _m, v) => stories.stories(c, v, r) },
  { method: "POST", path: new RegExp(`^/stories/${HASH}/seen$`), who: "member", handler: (c, _r, m, v) => stories.seen(c, v, m[1]!.toLowerCase()) },
  { method: "GET", path: new RegExp(`^/stories/${HASH}/views$`), who: "member", handler: (c, _r, m, v) => stories.views(c, v, m[1]!.toLowerCase()) },
  // The Lobby (lobby.ts): read every few seconds while it's open, well under READS' limit. 404 without LOBBY=on.
  { method: "GET", path: /^\/lobby$/, who: "member", handler: (c, r, _m, v) => lobby.lobby(c, v, r) },
  // Its live room: a WebSocket that says when to read (lobby-hub.ts). Counts as one read when it opens.
  { method: "GET", path: /^\/lobby\/live$/, who: "member", handler: (c, r, _m, v) => lobby.live(c, v, r) },
  { method: "POST", path: /^\/lobby$/, who: "member", limit: "MESSAGES", handler: (c, r, _m, v) => lobby.say(c, v, r) },
  { method: "GET", path: /^\/members$/, who: "member", handler: (c, r, _m, v) => members.members(c, v, r) },
  // What's new in the Fatline apps, from fatline.tech, for the web app (updates.ts). Reads nothing here.
  { method: "GET", path: /^\/updates$/, who: "member", handler: (c, r) => updates(c, r) },
  { method: "GET", path: new RegExp(`^/keys/${KEY}$`), who: "member", handler: (c, _r, m) => members.keyApproval(c, m[1]!.toLowerCase()) },
  { method: "PATCH", path: /^\/me$/, who: "member", handler: (c, r, _m, v) => members.updateProfile(c, v, r) },
  { method: "GET", path: /^\/me\/keys$/, who: "member", handler: (c, _r, _m, v) => myKeys(c, v) },
  // Free, like signing out, so a member can always end a browser they don't trust.
  { method: "DELETE", path: new RegExp(`^/me/keys/${KEY}$`), who: "member", daily: "free", handler: (c, _r, m, v) => endKey(c, v, m[1]!.toLowerCase()) },
  { method: "PUT", path: /^\/me\/push$/, who: "member", handler: (c, r, _m, v) => setPush(c, v, r) },
  { method: "PUT", path: /^\/me\/seen$/, who: "member", handler: (c, r, _m, v) => setSeen(c, v, r) },
  { method: "POST", path: /^\/me\/push\/test$/, who: "member", limit: "MESSAGES", handler: (c, _r, _m, v) => testPush(c, v) },
  // Free, like signing out, so a device can always stop hearing from the network.
  { method: "DELETE", path: /^\/me\/push$/, who: "member", daily: "free", handler: (c, _r, _m, v) => removePush(c, v) },
  { method: "PUT", path: new RegExp(`^/mutes/${FID}$`), who: "member", handler: (c, _r, m, v) => members.mute(c, v, m[1]!) },
  { method: "DELETE", path: new RegExp(`^/mutes/${FID}$`), who: "member", handler: (c, _r, m, v) => members.unmute(c, v, m[1]!) },
  { method: "POST", path: /^\/reports$/, who: "member", handler: (c, r, _m, v) => members.report(c, v, r) },
  // An error the app showed, for the admin (errors.ts). Limited like posting, since an app could loop on one.
  { method: "POST", path: /^\/errors$/, who: "member", limit: "MESSAGES", handler: (c, r, _m, v) => reportError(c, v, r) },
  { method: "POST", path: /^\/leave$/, who: "member", daily: "free", handler: (c, _r, _m, v) => members.leave(c, v) },

  // Join requests went with Farcaster: invites are the way in. Builds 40 and 41 still ask for the admin's
  // count of them, so the answer is none, reading nothing.
  { method: "GET", path: /^\/admin\/requests$/, who: "admin", handler: () => json({ requests: [] }) },
  { method: "POST", path: new RegExp(`^/admin/members/${FID}/remove$`), who: "admin", handler: (c, _r, m, v) => admin.remove(c, v, m[1]!) },
  { method: "POST", path: new RegExp(`^/admin/members/${FID}/sign-out$`), who: "admin", handler: (c, _r, m, v) => admin.signOut(c, v, m[1]!) },
  { method: "POST", path: new RegExp(`^/admin/posts/${HASH}/delete$`), who: "admin", handler: (c, _r, m, v) => admin.deletePost(c, v, m[1]!) },
  { method: "GET", path: /^\/admin\/blocks$/, who: "admin", handler: (c) => admin.blocks(c) },
  { method: "DELETE", path: new RegExp(`^/admin/blocks/${FID}$`), who: "admin", handler: (c, _r, m, v) => admin.unblock(c, v, m[1]!) },
  { method: "GET", path: /^\/admin\/invites$/, who: "admin", handler: (c) => admin.invites(c) },
  { method: "POST", path: /^\/admin\/invites$/, who: "admin", handler: (c, r, _m, v) => admin.createInvite(c, v, r) },
  { method: "DELETE", path: /^\/admin\/invites\/([A-Za-z0-9\-._~]{1,128})$/, who: "admin", handler: (c, _r, m, v) => admin.revokeInvite(c, v, m[1]!) },
  { method: "GET", path: /^\/admin\/settings$/, who: "admin", handler: (c) => admin.getSettings(c) },
  { method: "PATCH", path: /^\/admin\/settings$/, who: "admin", handler: (c, r, _m, v) => admin.updateSettings(c, v, r) },
  { method: "GET", path: /^\/admin\/reports$/, who: "admin", handler: (c) => admin.reports(c) },
  { method: "POST", path: /^\/admin\/reports\/(\d{1,16})\/resolve$/, who: "admin", handler: (c, _r, m, v) => admin.resolveReport(c, v, m[1]!) },
  { method: "GET", path: /^\/admin\/log$/, who: "admin", handler: (c) => admin.log(c) },
  { method: "POST", path: /^\/admin-link$/, who: "admin", handler: (c, _r, _m, v) => adminLink(c, v) },
];

/**
 * Counts a request against a limit a minute. Keyed by host too: every Worker on a Cloudflare account
 * whose limit has the same namespace_id shares its counts, so two networks from one wrangler.jsonc stay apart.
 */
async function limit(context: Context, binding: RateLimit | undefined, key: string) {
  if (binding && !(await binding.limit({ key: `${context.host} ${key}` })).success) throw new HttpError(429, "Too many requests. Try again in a minute.");
}

/** The address a request came from, as Cloudflare saw it. IPv6 counts by /64, the block one connection usually has. */
const address = (request: Request) => `ip:${addressBlock(request.headers.get("cf-connecting-ip") ?? "local")}`;

/** The route for a request, and what its path matched. */
function find(method: string, path: string): { route: Route; match: string[] } {
  const candidates = routes.filter((route) => route.path.test(path));
  const route = candidates.find((candidate) => candidate.method === method);
  if (!route) throw candidates.length ? new HttpError(405, "That route doesn't take that method.") : notFound();
  return { route, match: route.path.exec(path)! };
}

const NOBODY: Viewer = { fid: 0, role: "member", networkKey: "", browser: false };

/** Who's asking, once the route's limits a minute let them through. */
async function admit(context: Context, request: Request, route: Route): Promise<Viewer> {
  if (route.who === "anyone") {
    if (route.limit !== "none") await limit(context, context.env[route.limit], address(request));
    return NOBODY;
  }
  // Per address before the token is looked up, so made-up tokens can't each cost a database read without end.
  await limit(context, context.env.REQUESTS, address(request));
  const viewer = await signedIn(context, request);
  await limit(context, context.env.REQUESTS, `fid:${viewer.fid}`);
  // Reads count for the day only past FREE_READ, so they have their own limit a minute too.
  if (request.method === "GET") await limit(context, context.env.READS, `fid:${viewer.fid}`);
  if (route.limit === "MESSAGES") await limit(context, context.env.MESSAGES, `fid:${viewer.fid}`);
  if (route.who === "admin") admin.requireAdmin(viewer);
  return { ...viewer, feedbackReplies: features(request).has("feedback-replies") };
}

const OVER = {
  writes: "That's a lot of changes for one day. Try again tomorrow.",
  reads: "That's a lot of reading for one day. Try again tomorrow.",
};

/** The daily count a request adds to here, or null when it doesn't or its handler counts. */
function budget(route: Route, method: string): keyof typeof OVER | null {
  if (route.who !== "member" || route.daily) return null;
  return method === "GET" ? "reads" : "writes";
}

async function api(context: Context, request: Request, path: string): Promise<Response> {
  // An old build is asked to update before anything else, but naming the network takes a read, so the address limit comes first.
  if (tooOld(context, request)) {
    await limit(context, context.env.REQUESTS, address(request));
    throw await updateRequired(context);
  }
  // On a network that left Farcaster, an app that can't show it is asked to update, the same way.
  const cantShow = await cantShowLeft(context, request);
  if (cantShow) {
    await limit(context, context.env.REQUESTS, address(request));
    throw await leftUpdateRequired(context, cantShow);
  }
  const { route, match } = find(request.method, path);
  const viewer = await admit(context, request, route);
  // A member's work runs on a metered database, so one member can't spend the database's daily rows.
  const counts = budget(route, request.method);
  // A network with DAILY_READS=off never refuses a read, and still counts them for the admin's Usage page.
  if (counts === "writes" || (counts === "reads" && dailyReadsOn(context.env))) await checkDaily(context, viewer.fid, counts, OVER[counts]);
  const usage = { read: 0, written: 0 };
  const work = route.who === "member" ? { ...context, db: meter(context.db, usage), usage } : context;
  const response = await route.handler(work, request, match, viewer);
  if (counts === "writes" && response.ok) await countDaily(context, viewer.fid, "writes", usage.written).run();
  if (counts === "reads" && usage.read > FREE_READ) {
    const counting = countRead(context, viewer.fid, usage.read);
    if (!dailyReadsOn(context.env) && context.env.COST_HEADERS !== "1") context.waitUntil(counting);
    else await counting;
  }
  return response;
}

function contextFor(env: Env, host: string, now: number, waitUntil: (work: Promise<unknown>) => void): Context {
  return { env, db: env.DB, host, formerHosts: formerHosts(env), now, adminFid: null, waitUntil };
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return insecure(request) ?? secured(request, await measured(request, env, ctx));
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    await ensureSchema(env.DB);
    const host = env.NETWORK_HOST?.trim().toLowerCase() || "";
    const context = contextFor(env, host, Math.floor(controller.scheduledTime / 1000), (work) => ctx.waitUntil(work));
    await settleAdmin(context);
    await hourly(context);
  },
} satisfies ExportedHandler<Env>;

/**
 * The answer, and for local cost tests (COST_HEADERS on localhost) what it cost in D1 rows and which
 * statements it ran, so tests can hold each route to a budget and check every statement's query plan.
 */
async function measured(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (env.COST_HEADERS !== "1" || !/^(localhost|127\.0\.0\.1)$/.test(url.hostname)) return answer(request, env, ctx);
  // Migrations first, unmeasured: they aren't the route's, and their statements would overflow a header.
  await ensureSchema(env.DB);
  const cost: Usage = { read: 0, written: 0, sql: new Set() };
  const metered: Env = { ...env, DB: meter(env.DB, cost) };
  let response: Response;
  // The Console entrypoint, which only a service binding reaches in production (console.ts).
  const consolePath = /^\/__test\/console(\/.*)$/.exec(url.pathname)?.[1];
  if (consolePath === "/summary") {
    return json(await consoleSummary(env, { checkHub: url.searchParams.has("hub") }, (work) => ctx.waitUntil(work)));
  }
  if (consolePath === "/waiting") {
    const errors = url.searchParams.get("errors");
    return json(await consoleQueue(env, { show: url.searchParams.get("show") ?? undefined, errors: errors === null ? undefined : Number(errors) }, (work) => ctx.waitUntil(work)));
  }
  const marking = /^\/mark\/([^/]+)$/.exec(consolePath ?? "");
  if (marking && request.method === "POST") {
    return json(await consoleMarkFeedback(env, marking[1]!, await request.json(), (work) => ctx.waitUntil(work)));
  }
  if (consolePath) {
    const inner = new URL(`${url.protocol}//${url.host}${consolePath}${url.search}`);
    return consoleFetch(env, new Request(inner, request), (work) => ctx.waitUntil(work));
  }
  if (url.pathname === "/__test/hourly" && request.method === "POST") {
    const at = Number(url.searchParams.get("at")) || Math.floor(Date.now() / 1000);
    const context = contextFor(metered, metered.NETWORK_HOST?.trim().toLowerCase() || "", at, (work) => ctx.waitUntil(work));
    await settleAdmin(context);
    await hourly(context);
    response = new Response(null, { status: 204 });
  } else if (url.pathname === "/__test/daily" && request.method === "POST") {
    // Spends a member's day but `left` at once, so a test reaches a daily limit without a million reads.
    const kind = url.searchParams.get("kind") ?? "";
    if (!Object.hasOwn(DAILY, kind)) return new Response(null, { status: 400 });
    const context = contextFor(metered, metered.NETWORK_HOST?.trim().toLowerCase() || "", Math.floor(Date.now() / 1000), (work) => ctx.waitUntil(work));
    await countDaily(context, Number(url.searchParams.get("fid")), kind as keyof typeof DAILY,
      DAILY[kind as keyof typeof DAILY] - Number(url.searchParams.get("left"))).run();
    response = new Response(null, { status: 204 });
  } else {
    response = await answer(request, metered, ctx);
  }
  const answered = new Response(response.body, response);
  answered.headers.set("x-rows-read", String(cost.read));
  answered.headers.set("x-rows-written", String(cost.written));
  answered.headers.set("x-sql", base64(new TextEncoder().encode(JSON.stringify([...cost.sql!]))));
  return answered;
}

/**
 * Everything the Worker answers, in order, each with the limit a minute by address that comes before
 * anything is read. The API's routes have their own. A handler that gives null leaves the request to
 * the ones after it.
 */
interface Surface {
  path: RegExp;
  methods?: string[];
  limit: "REQUESTS" | "PICTURES" | "JOINS" | "none";
  /** It reads the database, so the schema must be ready. */
  database: boolean;
  handler: (context: Context, request: Request, match: string[]) => Promise<Response | null> | Response | null;
}

/** The web app's own pages, besides a post's and an invite's links. One document answers them all. */
const WEB_PAGE = /^\/(?:|activity(?:\/p\/0x[0-9a-fA-F]{40}|\/updates)?|members(?:\/\d{1,16})?|settings(?:\/(?:browsers|passkeys|profile|leave|updates))?)$/;

const surfaces: Surface[] = [
  { path: /^\/api\/v1(\/.*)?$/, limit: "none", database: true, handler: (c, r, m) => api(c, r, m[1] || "/") },
  // The web app, on a network with WEB=on and its files: the pages on a computer, a pointer to the
  // iPhone app on a phone. Each reads nothing, and gives null anywhere else, which ends in a 404.
  { path: WEB_PAGE, methods: ["GET", "HEAD"], limit: "none", database: false, handler: async (c, r) => (await webPage(c, r)) ?? phonePage(c, r) },
  { path: /^\/app\/[A-Za-z0-9._-]+$/, methods: ["GET", "HEAD"], limit: "none", database: false, handler: (c, r, m) => webFile(c, r, m[0]!) },
  { path: /^\/sw\.js$/, methods: ["GET", "HEAD"], limit: "none", database: false, handler: (c, r) => webWorker(c, r) },
  // A post's link and an invite's link open in the app on a computer. A phone falls through to their own pages below.
  // With WEB_LINKS=off they keep their own pages everywhere.
  { path: /^\/(?:p\/0x[0-9a-fA-F]{40}|i\/[A-Za-z0-9\-._~]{1,128})$/, methods: ["GET", "HEAD"], limit: "none", database: false, handler: (c, r) => (webLinksOn(c.env) ? webPage(c, r) : null) },
  // The pages look up a cookie or a one-time link on every request.
  { path: /^\/admin(\/.*)?$/, limit: "REQUESTS", database: true, handler: (c, r, m) => adminPages(c, r, m[0]!) },
  // Anyone with a link can load it, and each load reads D1 and R2.
  {
    path: /^\/media\/([^/]+)\/(display|thumb|original)$/, methods: ["GET"], limit: "PICTURES", database: true,
    handler: (c, r, m) => (MEDIA_ID.test(m[1]!) ? serve(c, r, m[1]!, m[2] as Size) : null),
  },
  { path: /^\/icon$/, methods: ["GET", "HEAD"], limit: "PICTURES", database: false, handler: (c, r) => serveIcon(c.env, r) },
  // An invite's link. Its fonts read nothing; the page itself could be guessed at, so it has the join limit.
  { path: /^\/i\/fonts\/([^/]+)$/, methods: ["GET", "HEAD"], limit: "none", database: false, handler: (_c, _r, m) => fontResponse(m[1]!) },
  { path: /^\/i\/([^/]{1,200})$/, methods: ["GET", "HEAD"], limit: "JOINS", database: true, handler: (c, r, m) => invitePage(c, r, m[1]!) },
  { path: /^\/p\/(0x[0-9a-fA-F]{40})$/, methods: ["GET"], limit: "none", database: false, handler: (c, _r, m) => openPage(c.host, m[1]!.toLowerCase()) },
  // A welcome-back link, whose code rides after the #. Reads nothing.
  { path: /^\/b$/, methods: ["GET"], limit: "none", database: false, handler: (c) => backPage(c.host, webReady(c.env)) },
  // Where that page sends the code on, still after the #, to the web app: on a phone too, for one
  // without Fatline. Reads nothing. A 404 without the web app.
  { path: /^\/welcome-back$/, methods: ["GET", "HEAD"], limit: "none", database: false, handler: (c, r) => webPage(c, r, true) },
  // A browser's sign-in link, where no app opened it. Reads nothing. A 404 without WEB=on.
  {
    path: new RegExp(`^/w/${KEY}$`), methods: ["GET"], limit: "none", database: false,
    handler: (c, r, m) => (webOn(c.env) ? browserPage(c.host, m[1]!.toLowerCase(), new URL(r.url).searchParams) : null),
  },
  // Apple's CDN fetches it with no cookies, and it reads nothing. A 404 without APPLE_APP_ID.
  {
    path: /^\/\.well-known\/apple-app-site-association$/, methods: ["GET", "HEAD"], limit: "none", database: false,
    handler: (c) => appSiteAssociation(c.env),
  },
];

async function answer(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  // An address the network had before it moved answers only with where it went, and reads nothing.
  const moved = movedAnswer(env, request);
  if (moved) return moved;
  const pathname = new URL(request.url).pathname;
  const context = contextFor(env, hostFor(env, request), Math.floor(Date.now() / 1000), (work) => ctx.waitUntil(work));
  try {
    for (const surface of surfaces) {
      const match = surface.path.exec(pathname);
      if (!match || (surface.methods && !surface.methods.includes(request.method))) continue;
      if (surface.limit !== "none") await limit(context, env[surface.limit], address(request));
      if (surface.database) {
        await ensureSchema(env.DB);
        await settleAdmin(context);
      }
      const response = await surface.handler(context, request, match);
      if (response) return response;
    }
    // Includes /m/{id}, the address an image has inside a signed message, which serves nothing.
    throw notFound();
  } catch (error) {
    if (error instanceof HttpError) return errorResponse(error);
    console.error(error);
    return json({ message: "Something went wrong on the server." }, 500);
  }
}
