import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, test } from "node:test";
import type { NetworkClient } from "../client/client.ts";
import { Ed25519Key, signLink } from "../client/keys.ts";
import { newPerson, startNetwork, TEST_PNG } from "../client/local.ts";
import type { TestNetwork } from "../client/local.ts";
import { makeLike, makePost, makeRemoval, makeStory } from "../src/protocol/messages.ts";
import { toHex } from "../src/protocol/protobuf.ts";
import { MIGRATIONS } from "../src/server/migrations.ts";

/**
 * What each route costs in D1 rows, on a network of a known size, and the query plan of every statement
 * the routes and the hourly job run. The Worker reports both in COST_HEADERS mode. A route over its
 * budget, or a new full scan of a table that grows, fails here instead of reaching a reviewer.
 * COST_DEBUG=1 prints what each route measured, for setting a budget.
 */

const admin = newPerson("owner");
let network: TestNetwork;
let owner: NetworkClient;
const members: NetworkClient[] = [];
let root = "";
const statements = new Set<string>();

interface Cost {
  status: number;
  read: number;
  written: number;
}

async function cost(response: Response): Promise<Cost> {
  for (const sql of JSON.parse(Buffer.from(response.headers.get("x-sql") ?? "W10=", "base64").toString()) as string[]) statements.add(sql);
  await response.arrayBuffer();
  return { status: response.status, read: Number(response.headers.get("x-rows-read")), written: Number(response.headers.get("x-rows-written")) };
}

const api = (client: NetworkClient, method: string, path: string, body?: RequestInit["body"], type = "application/json") =>
  network.fetch(`/api/v1${path}`, { method, headers: { authorization: `Bearer ${client.membership.token}`, "content-type": type }, body });

const send = (client: NetworkClient, bytes: Uint8Array) => api(client, "POST", "/messages", bytes as RequestInit["body"], "application/octet-stream");

before(async () => {
  network = await startNetwork({ vars: { COST_HEADERS: "1", STORIES: "on", WEB: "on", LOBBY: "on" } });
  owner = await network.open(admin);
  await owner.signIn();
  for (let index = 0; index < 12; index++) {
    const client = await network.open(newPerson(`m${index}`), (await owner.createInvite()).code);
    await client.signIn();
    members.push(client);
  }
  // 150 posts, and a thread of 250 replies with a like from everyone.
  for (let index = 0; index < 150; index++) await members[index % 12]!.post({ text: `Post ${index}` });
  root = await owner.post({ text: "A long thread" });
  for (let index = 0; index < 250; index++) await members[index % 12]!.reply({ fid: admin.fid, hash: root }, { text: `Reply ${index}` });
  for (const member of members) await member.like({ fid: admin.fid, hash: root });
});

after(async () => {
  await network?.stop();
});

/**
 * Ten checks' rows, by what they read, for "a device's checks while others post and like". Measured
 * November 28, 2026 at 2,970, 3,820, and 360 while any post or like moved every tag; 3,010, 90, and 160
 * once Activity and stories each had their own (store.ts, versionTag).
 */
const GUARD = { feed: 3300, activity: 200, stories: 250 };

/** Each route's budget, a little over what it measured on this network when the test was written. */
describe("what each route costs", () => {
  const within = (measured: Cost, budget: { read?: number; written?: number }, what: string) => {
    if (process.env.COST_DEBUG) console.log(what, measured.read, measured.written);
    assert.ok(measured.status < 400, `${what} answered ${measured.status}`);
    if (budget.read !== undefined) assert.ok(measured.read <= budget.read, `${what} read ${measured.read} rows, over ${budget.read}`);
    if (budget.written !== undefined) assert.ok(measured.written <= budget.written, `${what} wrote ${measured.written} rows, over ${budget.written}`);
  };

  test("reads", async () => {
    within(await cost(await api(owner, "GET", "/feed")), { read: 180, written: 8 }, "the feed");
    within(await cost(await api(owner, "GET", "/feed")), { read: 10, written: 0 }, "the feed again, from the cache");
    within(await cost(await api(owner, "GET", "/feed?replies=1")), { read: 220, written: 6 }, "the feed with replies");
    within(await cost(await api(owner, "GET", "/feed?threads=1")), { read: 340, written: 6 }, "the feed one conversation an item");
    within(await cost(await api(owner, "GET", "/activity")), { read: 400, written: 4 }, "activity");
    within(await cost(await api(owner, "GET", "/activity?likes=1")), { read: 480, written: 4 }, "activity with likes");
    within(await cost(await api(owner, "GET", `/posts/${root}`)), { read: 600, written: 4 }, "a thread's first page of 200");
    await members[2]!.mute(members[3]!.fid);
    within(await cost(await api(members[2]!, "GET", `/posts/${root}`)), { read: 800, written: 4 }, "a thread's first page, muting someone in it");
    within(await cost(await api(members[2]!, "GET", "/feed?threads=1")), { read: 420, written: 6 }, "the feed one conversation an item, muting someone");
    await members[2]!.unmute(members[3]!.fid);
    within(await cost(await api(members[5]!, "GET", `/posts/${root}/likes`)), { read: 80, written: 4 }, "who liked a post, all 12");
    within(await cost(await api(members[5]!, "GET", `/posts/${root}/likes?limit=3`)), { read: 30, written: 4 }, "the 3 newest likers, for an opened post");
    within(await cost(await api(owner, "GET", "/members")), { read: 60, written: 0 }, "the member list");
    within(await cost(await api(owner, "GET", "/network")), { read: 15, written: 0 }, "the network");
  });

  test("changes", async () => {
    const handles = new Map((await owner.members()).map((member) => [member.username, member.fid]));
    const mentions = [...handles.keys()].filter((name) => name.startsWith("m")).slice(0, 10).map((name) => `@${name}`).join(" ");
    const [poster, liker] = [members[0]!, members[1]!];
    const post = await makePost(poster.fid, { text: mentions, handles, embeds: [{ url: "https://x.example/test/page.html" }, { url: "https://y.example/a" }] },
      poster.membership.networkKey);
    within(await cost(await send(poster, post.bytes)), { read: 100, written: 60 }, "a post with ten mentions and two links");
    const previews = JSON.stringify({ previews: [{ url: "https://x.example/test/page.html", title: "A page", description: "About it" }] });
    within(await cost(await api(poster, "PUT", `/posts/${post.hash}/previews`, previews)), { read: 60, written: 10 }, "a post's previews from its app");
    within(await cost(await api(owner, "GET", "/feed")), { read: 180, written: 6 }, "the feed, with that post's previews");
    within(await cost(await send(liker, (await makeLike(liker.fid, { fid: poster.fid, hash: post.hash }, liker.membership.networkKey)).bytes)),
      { read: 55, written: 10 }, "a like, on a post with ten mentions");
    within(await cost(await send(poster, (await makeRemoval(poster.fid, post.hash, poster.membership.networkKey)).bytes)),
      { read: 115, written: 35 }, "a delete");
    within(await cost(await api(members[2]!, "PATCH", "/me", JSON.stringify({ bio: "Hello" }))), { read: 15, written: 5 }, "a profile change");
    within(await cost(await api(members[2]!, "PUT", `/mutes/${members[3]!.fid}`)), { read: 10, written: 5 }, "a mute");
    within(await cost(await api(members[2]!, "POST", "/media", TEST_PNG as RequestInit["body"], "image/png")), { read: 10, written: 10 }, "an upload");

    // Ten pictures: one read checks them all, and the feed reads their sizes together.
    const pictureTaker = members[4]!;
    const uploads: string[] = [];
    for (let index = 0; index < 10; index++) {
      uploads.push(((await (await api(pictureTaker, "POST", "/media", TEST_PNG as RequestInit["body"], "image/png")).json()) as { url: string }).url);
    }
    const pictured = await makePost(pictureTaker.fid, { text: "Ten pictures", embeds: uploads.map((url) => ({ url })) }, pictureTaker.membership.networkKey);
    within(await cost(await send(pictureTaker, pictured.bytes)), { read: 110, written: 45 }, "a post with ten pictures");
    within(await cost(await api(owner, "GET", "/feed")), { read: 180, written: 6 }, "the feed, with ten pictures in it");
    within(await cost(await send(pictureTaker, (await makeRemoval(pictureTaker.fid, pictured.hash, pictureTaker.membership.networkKey)).bytes)),
      { read: 135, written: 50 }, "deleting a post with ten pictures");
  });

  test("browsers", async () => {
    const member = members[4]!;
    const browser = Ed25519Key.random();
    const asking = () => network.fetch("/api/v1/link", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(signLink(network.host, browser)) });
    assert.equal((await cost(await asking())).status, 404);
    await member.approveBrowser(browser.publicKey, "Chrome on Mac");
    within(await cost(await asking()), { read: 6, written: 0 }, "a browser asking who approved it");
    within(await cost(await api(member, "GET", "/me/keys")), { read: 12, written: 0 }, "a member's own keys");
    // 9 since members' own devices are the network's (`how` "invite", not "custody"), whose last key
    // ending is checked for, one row more.
    within(await cost(await api(member, "DELETE", `/me/keys/${toHex(browser.publicKey)}`)), { read: 9, written: 4 }, "ending a browser's key");
  });

  test("the admin's lists", async () => {
    // Join requests went with Farcaster; builds 40 and 41 still ask for their count.
    within(await cost(await api(owner, "GET", "/admin/requests")), { read: 3 }, "requests, none: only the sign-in's rows");
    within(await cost(await api(owner, "GET", "/admin/log")), { read: 520 }, "the log");
  });

  test("a device's checks while others post and like", async () => {
    // Each device checks the feed, Activity, and stories once a minute, all against its member's daily
    // reads. On a busy network others post and like between checks, none of it about this viewer: the
    // feed changes each time, but Activity and stories shouldn't cost more than a cached answer.
    // The owner, whose Activity is long: the thread of 250 replies, liked by everyone.
    const [viewer, poster, liker] = [owner, members[8]!, members[9]!];
    const told = [await poster.story({ text: "A story" }), await liker.story({ text: "Another" })];
    const paths = ["/feed?threads=1", "/activity?likes=1&quotes=1&joins=1&stories=1", "/stories"];
    const check = async () => Promise.all(paths.map(async (path) => (await cost(await api(viewer, "GET", path))).read));
    await check();
    const totals = paths.map(() => 0);
    for (let round = 0; round < 10; round++) {
      const hash = await poster.post({ text: `Busy ${round}` });
      await liker.like({ fid: poster.fid, hash });
      (await check()).forEach((read, index) => (totals[index]! += read));
    }
    // The stories test counts live stories of its own.
    await poster.remove(told[0]!);
    await liker.remove(told[1]!);
    if (process.env.COST_DEBUG) console.log("ten checks, by path", paths, totals);
    const [feed, activity, stories] = totals as [number, number, number];
    assert.ok(feed <= GUARD.feed, `ten checks' feeds read ${feed} rows, over ${GUARD.feed}`);
    assert.ok(activity <= GUARD.activity, `ten checks' Activity read ${activity} rows, over ${GUARD.activity}`);
    assert.ok(stories <= GUARD.stories, `ten checks' stories read ${stories} rows, over ${GUARD.stories}`);
  });

  test("a member's day of reads", async () => {
    const reader = await network.open(newPerson("reader"), (await owner.createInvite()).code);
    await reader.signIn();
    // A new cursor each time misses the cache, so each read reads a page of the feed, past FREE_READ.
    const page = (index: number) =>
      api(reader, "GET", `/feed?cursor=${Buffer.from(`${Math.floor(Date.now() / 1000) + 3600 - index}:0x${"f".repeat(40)}`).toString("base64url")}`);
    const spent = await network.fetch(`/__test/daily?fid=${reader.fid}&kind=reads&left=1`, { method: "POST" });
    assert.equal(spent.status, 204);
    for (let index = 0; index < 3; index++) assert.equal((await cost(await api(reader, "GET", "/network"))).status, 200, "a read of a few rows doesn't count");
    const last = await cost(await page(0));
    assert.equal(last.status, 200, "the day's last read");
    assert.ok(last.read > 100, `a page of the feed read only ${last.read} rows`);
    const refused = await page(1);
    assert.equal(refused.status, 429);
    assert.match(await refused.text(), /lot of reading for one day/);
    assert.equal((await cost(await api(reader, "GET", "/network"))).status, 429, "every read waits for tomorrow");
    assert.ok(await reader.post({ text: "Changes still work" }));
    assert.equal((await cost(await api(owner, "GET", "/feed"))).status, 200, "it's per member");
  });

  test("the hourly job", async () => {
    const now = Math.floor(Date.now() / 1000);
    within(await cost(await network.fetch(`/__test/hourly?at=${now + 3600}`, { method: "POST" })), { read: 150, written: 20 }, "the hourly job");
    within(await cost(await network.fetch(`/__test/hourly?at=${now + 7200}`, { method: "POST" })), { read: 150, written: 20 }, "the hourly job again");
  });

  // Read every few seconds while it's open, so a read must stay small, and presence writes at most every 20 seconds.
  test("the lobby", async () => {
    const [one, two] = [members[3]!, members[4]!];
    for (let index = 0; index < 20; index++) await (index % 2 ? one : two).say(`Line ${index}`);
    // The session and key checks, the insert, and the speaker's face for the answer. Five written: the row,
    // its two indexes (time for the hourly delete, fid for a removal), and AUTOINCREMENT's counter, which
    // keeps ids growing after the newest line expires, so a poll's `after` never skips one.
    within(await cost(await api(one, "POST", "/lobby", JSON.stringify({ text: "One more" }))), { read: 15, written: 5 }, "a line");
    within(await cost(await api(two, "GET", "/lobby?here=1")), { read: 60, written: 3 }, "the room, opening it");
    within(await cost(await api(two, "GET", "/lobby?here=1&after=21")), { read: 15, written: 0 }, "the room again, nothing new, within 20 seconds");
    within(await cost(await api(one, "GET", "/lobby")), { read: 60, written: 0 }, "Home's bar");
  });

  // Last: its hourly run is a day ahead, which ends everyone's sessions.
  test("stories", async () => {
    const [teller, watcher] = [members[5]!, members[6]!];
    const upload = ((await (await api(teller, "POST", "/media", TEST_PNG as RequestInit["body"], "image/png")).json()) as { url: string }).url;
    const story = await makeStory(teller.fid, { text: "A story", image: upload }, teller.membership.networkKey);
    within(await cost(await send(teller, story.bytes)), { read: 75, written: 30 }, "a story with a picture");
    for (let index = 0; index < 11; index++) await members[index]!.story({ text: `Story ${index}` });
    within(await cost(await api(watcher, "GET", "/stories")), { read: 130, written: 8 }, "the stories");
    within(await cost(await api(watcher, "GET", "/stories")), { read: 25, written: 0 }, "the stories again, from the cache");
    within(await cost(await api(watcher, "POST", `/stories/${story.hash}/seen`)), { read: 10, written: 5 }, "watching a story");
    within(await cost(await send(watcher, (await makeLike(watcher.fid, { fid: teller.fid, hash: story.hash }, watcher.membership.networkKey)).bytes)),
      { read: 30, written: 10 }, "liking a story");
    within(await cost(await api(teller, "GET", `/stories/${story.hash}/views`)), { read: 20, written: 0 }, "who watched a story");
    within(await cost(await api(teller, "GET", "/activity?likes=1&stories=1")), { read: 120, written: 4 }, "activity with likes on stories");
    const now = Math.floor(Date.now() / 1000);
    // 90: it also deletes the lobby test's 21 lines, an hour past theirs, and their presence.
    within(await cost(await network.fetch(`/__test/hourly?at=${now + 25 * 60 * 60}`, { method: "POST" })), { read: 600, written: 90 },
      "the hourly job, ending 12 stories, a day ahead");
  });
});

/**
 * Statements allowed to read a whole table, each with why. Anything else that scans a table fails.
 * Matched against the statement with its whitespace collapsed.
 */
const ALLOWED_SCANS: { table: string; statement: RegExp; why: string }[] = [
  { table: "settings", statement: /^SELECT key, value FROM settings$/, why: "a handful of rows" },
  { table: "members", statement: /^SELECT \* FROM members ORDER BY joined, fid$/, why: "GET /members lists every member by design" },
  { table: "members", statement: /^SELECT fid, username FROM members$/, why: "every name, for mentions; one row a member" },
  { table: "admin_log", statement: /^SELECT id, time, admin, action, detail FROM admin_log ORDER BY id DESC LIMIT/, why: "newest first, stopped by LIMIT" },
  { table: "p", statement: /^SELECT p\.hash, .* FROM posts p WHERE \(p\.parent_fid IS NULL OR .* ORDER BY p\.time DESC, p\.hash DESC LIMIT 51$/,
    why: "the feed with replies: posts_newest in order, stopped by LIMIT" },
  { table: "p", statement: /^SELECT p\.hash, .* FROM posts p INDEXED BY posts_by_active WHERE p\.parent IS NULL .* ORDER BY p\.active DESC, p\.hash DESC LIMIT 51$/,
    why: "the feed one conversation an item: posts_by_active in order, stopped by LIMIT" },
  { table: "posts", statement: /^DELETE FROM posts WHERE deleted IS NOT NULL AND reply_count = 0$/,
    why: "posts_empty_placeholders, empty except in the middle of a delete" },
  { table: "used_signatures", statement: /^DELETE FROM used_signatures WHERE expires/, why: "hourly; only five minutes of sign-ins" },
  { table: "admin_links", statement: /^DELETE FROM admin_links WHERE expires/, why: "hourly; a few at most" },
  { table: "admin_sessions", statement: /^DELETE FROM admin_sessions WHERE expires/, why: "hourly; a few at most" },
  { table: "daily_counts", statement: /^DELETE FROM daily_counts WHERE day/, why: "hourly; 30 days of reads, which an index on day would walk too" },
  { table: "removed", statement: /^DELETE FROM removed WHERE removed/, why: "hourly; two days of deletes" },
  { table: "posts", statement: /^SELECT 1 FROM posts WHERE story = 1 AND deleted IS NULL LIMIT 1$/,
    why: "hourly; posts_live_stories, stopped at its first entry" },
];

describe("every statement's query plan", () => {
  test("reads a whole table only where it's allowed", () => {
    assert.ok(statements.size > 30, `only ${statements.size} statements were seen`);
    const db = new DatabaseSync(":memory:");
    for (const sql of MIGRATIONS.flat()) db.exec(sql);
    const unexpected: string[] = [];
    const used = new Set<(typeof ALLOWED_SCANS)[number]>();
    // And every statement in a trigger, with the row it was fired for as parameters.
    const triggers = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger'").all() as { sql: string }[];
    const bodies = triggers.flatMap(({ sql }) => /\bBEGIN\b([\s\S]*)\bEND$/.exec(sql.trim())![1]!.split(";"))
      .map((body) => body.trim().replace(/\b(NEW|OLD)\.\w+/g, "?")).filter(Boolean);
    assert.ok(bodies.length > 20, `only ${bodies.length} trigger statements were seen`);
    for (const sql of [...statements, ...bodies]) {
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((row) => row.detail);
      const flat = sql.replace(/\s+/g, " ").trim();
      for (const step of plan) {
        const table = /^SCAN (\w+)/.exec(step)?.[1];
        // json_each, a CTE, a subquery's own rows, or a constant row aren't a table.
        // gone is the muted-branch CTE in posts.ts, and g its recursive step.
        if (!table || ["json_each", "CONSTANT", "j", "e", "gone", "g"].includes(table) || step.includes("VIRTUAL TABLE")) continue;
        const allowed = ALLOWED_SCANS.find((entry) => entry.table === table && entry.statement.test(flat));
        if (allowed) used.add(allowed);
        else unexpected.push(`${step}\n    ${flat}`);
      }
    }
    assert.deepEqual(unexpected, [], `Full scans not on the list:\n${unexpected.join("\n")}`);
    // The list stays short: a scan that no longer happens comes off it.
    const stale = ALLOWED_SCANS.filter((entry) => !used.has(entry)).map((entry) => `${entry.table}: ${entry.statement}`);
    assert.deepEqual(stale, [], "Allowed scans that no longer happen");
  });
});
