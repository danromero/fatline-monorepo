import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import jsQR from "jsqr";
import { newPerson, TEST_PNG } from "../client/local.ts";
import type { ActivityPage, FeedJoin, Member, MyKey, NetworkInfo, Post, Thread, ThreadsPage, UploadedImage } from "../src/protocol/api.ts";
import { fromHex } from "../src/protocol/protobuf.ts";
import { Api, ApiError, Offline } from "../web/src/lib/api.ts";
import { aboveReply, activityLines, conversationOf, feedRows, firstPicture, peopleNames, postLine, shownText } from "../web/src/lib/feed.ts";
import { newKey, signText } from "../web/src/lib/keys.ts";
import { feedWith, Outbox, threadWith } from "../web/src/lib/outbox.ts";
import type { Pending } from "../web/src/lib/outbox.ts";
import { askLink, linkURL } from "../web/src/lib/link.ts";
import { pictureLook } from "../web/src/lib/picture.ts";
import { qrMatrix, qrPath } from "../web/src/lib/qr.ts";
import { browserName, openSession } from "../web/src/lib/signin.ts";
import type { Identity, Standing } from "../web/src/lib/signin.ts";
import { due, IDLE_AFTER_MS, returns, TICK_MS } from "../web/src/lib/pace.ts";
import { memoryStore } from "../web/src/lib/store.ts";
import type { Store } from "../web/src/lib/store.ts";
import { ago, shortDay } from "../web/src/lib/time.ts";
import { updateMeta, updateRow } from "../web/src/lib/updates.ts";
import type { FatlineUpdate } from "../src/protocol/api.ts";
import { composeLike, composePost, composeRemoval, linksIn } from "../web/src/lib/write.ts";
import { alice, bob, carol, erin, findPost, useCabin } from "./fixtures.ts";

/**
 * The web app's own code, below its screens: its keys, signing in by a phone's approval, and reads
 * kept on the computer. Run here in Node against the real Worker, with a network of this file's own.
 */

/** Where this network's admin manages it from a computer, as a console in front of its admin pages would be. */
const CONSOLE = "https://admin.example/n/cabin/admin";
const fixture = useCabin({ WEB: "on", ADMIN_URL: CONSOLE });
const { as } = fixture;
/** The app's requests, sent to the test network instead of the page's own address. A switch cuts the connection. */
let online = true;
const send = (path: string, init: RequestInit) => (online ? fixture.network.fetch(`/api/v1${path}`, init) : Promise.reject(new TypeError("offline")));

/**
 * Signs a browser in as the app does once its code is scanned: it makes a key of its own, `person`'s
 * phone approves it, the browser asks whose key it now is, and signs in with it.
 */
async function scanIn(api: Api, store: Store, person: typeof bob, name = "Chrome on Mac"): Promise<Standing> {
  const key = await newKey();
  await as(person).approveBrowser(key.publicKey, name);
  const answer = await askLink(api, fixture.network.host, key);
  const identity: Identity = { fid: answer.fid, host: fixture.network.host, network: key };
  await store.set("identity", identity);
  return answer.status === "approved" ? openSession(api, store, identity) : "pending";
}

describe("a browser's key", () => {
  test("signs text the way the approvals are signed", async () => {
    const key = await newKey();
    assert.equal(key.publicKey.length, 32);
    const signature = fromHex(await signText(key, "Fatline session\nnetwork: example"))!;
    assert.ok(ed25519.verify(signature, new TextEncoder().encode("Fatline session\nnetwork: example"), key.publicKey));
    await assert.rejects(crypto.subtle.exportKey("pkcs8", key.pair.privateKey), "the private half can't be read out");
  });
});

describe("signing in from a browser", () => {
  const store = memoryStore();
  const api = new Api(store, send);

  test("gets in on a phone's approval, under the name it gave, and reads the network", async () => {
    assert.equal(await scanIn(api, store, bob), "approved");
    const network = (await api.read<NetworkInfo>("/network")).data;
    assert.equal(network.you.fid, bob.fid);
    assert.equal(network.name, "Cabin");
    const mine = (await api.read<{ keys: MyKey[] }>("/me/keys")).data.keys;
    assert.deepEqual(mine.map((key) => [key.label, key.current]), [["Chrome on Mac", true], [null, false]]);
    assert.ok(mine.some((key) => key.current && key.signedIn));
    // What it keeps: its key, and whose it is. No device key, no approval, nothing of a recovery phrase.
    assert.deepEqual(Object.keys((await store.get<Identity>("identity"))!).sort(), ["fid", "host", "network"]);
  });

  test("signs in again with its key alone", async () => {
    const identity = (await store.get<Identity>("identity"))!;
    api.token = "ended-or-made-up-token-000000";
    await assert.rejects(api.read("/network"), (error: unknown) => error instanceof ApiError && error.status === 401);
    assert.equal(await openSession(api, store, identity), "approved");
    assert.equal((await api.read<NetworkInfo>("/network")).data.you.fid, bob.fid);
  });

  test("keeps what it read, asks with its tag, and shows the kept answer offline", async () => {
    await as(alice).post({ text: "Kept on the computer" });
    const first = await api.read<ThreadsPage>("/feed?threads=1");
    assert.ok(first.live);
    assert.equal(first.data.items[0]!.post.text, "Kept on the computer");

    // The second read sends the tag, and the network answers 304 with nothing in it.
    let statuses: number[] = [];
    const features: (string | null)[] = [];
    const counting = new Api(store, async (path, init) => {
      features.push(new Headers(init.headers).get("fatline-features"));
      const response = await send(path, init);
      statuses.push(response.status);
      return response;
    });
    counting.token = api.token;
    assert.deepEqual((await counting.read<ThreadsPage>("/feed?threads=1")).data, first.data);
    assert.deepEqual(statuses, [304]);
    assert.deepEqual(features, ["feedback-replies"], "it says it shows replies from feedback, on every request");

    online = false;
    const kept = await api.read<ThreadsPage>("/feed?threads=1");
    assert.equal(kept.live, false);
    assert.deepEqual(kept.data, first.data);
    await assert.rejects(api.read("/activity"), Offline, "nothing kept, nothing to show");
    online = true;
  });
});

describe("signing in by scanning", () => {
  test("puts the key, the browser's name, the time, and an invite in the link", () => {
    const key = fromHex(`0x${"c4".repeat(32)}`)!;
    assert.equal(linkURL("https://pine.example", key, "Chrome on Mac", 1795600000), `https://pine.example/w/0x${"c4".repeat(32)}?name=Chrome+on+Mac&t=1795600000`);
    assert.equal(new URL(linkURL("https://pine.example", key, "Chrome on Mac", 1795600000, "abc-123")).searchParams.get("invite"), "abc-123");
  });

  test("draws a code a camera reads back as the link", () => {
    const url = linkURL("https://stories.fatline.tech", fromHex(`0x${"c4".repeat(32)}`)!, "Chrome on Mac", 1795600000, "ABCDEFGHJK");
    const matrix = qrMatrix(url);
    // As the screen draws it: four pixels a square, with the quiet border a reader needs.
    const [scale, border] = [4, 4];
    const side = (matrix.length + border * 2) * scale;
    const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
    matrix.forEach((row, y) => row.forEach((dark, x) => {
      if (!dark) return;
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) pixels.set([10, 47, 29, 255], (((y + border) * scale + dy) * side + (x + border) * scale + dx) * 4);
    }));
    const read = ((jsQR as unknown as { default?: typeof jsQR }).default ?? jsQR)(pixels, side, side);
    assert.equal(read?.data, url);
    assert.equal(qrPath([[true, false], [false, true]]), "M0 0h1v1h-1zM1 1h1v1h-1z");
  });

  test("hears nothing until a phone approves its key, then signs in with that key alone", async () => {
    const store = memoryStore();
    const api = new Api(store, send);
    const key = await newKey();
    await assert.rejects(askLink(api, fixture.network.host, key), (error: unknown) => error instanceof ApiError && error.status === 404 && error.code === "not-linked");
    assert.equal(await as(bob).approveBrowser(key.publicKey, "Chrome on Mac"), "approved");
    assert.deepEqual(await askLink(api, fixture.network.host, key), { fid: bob.fid, status: "approved" });
    // No device key and no approvals of its own: the phone's vouch for it.
    const identity: Identity = { fid: bob.fid, host: fixture.network.host, network: key };
    assert.equal(await openSession(api, store, identity), "approved");
    assert.equal((await api.read<NetworkInfo>("/network")).data.you.fid, bob.fid);
    const mine = (await api.read<{ keys: MyKey[] }>("/me/keys")).data.keys.find((each) => each.current);
    assert.equal(mine?.label, "Chrome on Mac");
  });
});

describe("writing from a browser", () => {
  // Its own sign-in, as carol, so nothing here depends on the tests above.
  const store = memoryStore();
  const api = new Api(store, send);
  const outbox = new Outbox(store, api);
  let me: Identity;
  let members: Member[];
  let first = "";

  test("posts with the browser's key, mentions and all, and the network takes it", async () => {
    assert.equal(await scanIn(api, store, carol), "approved");
    me = (await store.get<Identity>("identity"))!;
    members = (await api.read<{ members: Member[] }>("/members")).data.members;
    const pending = await composePost(me.fid, me.network, { text: "  From the web, @bob. https://example.org/a.  ", pictures: [] }, members);
    assert.equal(pending.post!.text, "From the web, @bob. https://example.org/a.");
    assert.deepEqual(pending.post!.mentions, [{ fid: bob.fid, username: "bob" }]);
    await outbox.add(pending);
    assert.deepEqual(await outbox.flush(), { changed: true, refused: [], offline: false });
    first = pending.id;
    const seen = findPost((await as(alice).feed()).posts, first)!;
    assert.equal(seen.fid, carol.fid);
    assert.equal(seen.text, "From the web, @bob. https://example.org/a.");
    assert.deepEqual(seen.mentions, [{ fid: bob.fid, username: "bob" }]);
    assert.deepEqual(seen.embeds.map((embed) => embed.type === "link" && embed.url), ["https://example.org/a"]);
    assert.equal((await outbox.settle()).length, 0);
  });

  test("uploads a picture and posts it", async () => {
    const image = (await api.request<UploadedImage>("POST", "/media", TEST_PNG, { "content-type": "image/png" })).data;
    await outbox.add(await composePost(me.fid, me.network, { text: "", pictures: [{ ...image, preview: "blob:local" }] }, members));
    assert.deepEqual((await outbox.flush()).refused, []);
    const embed = (await as(alice).feed()).posts.find((post) => post.fid === carol.fid && post.embeds.some((each) => each.type === "image"))!.embeds[0]!;
    assert.ok(embed.type === "image" && embed.width === image.width && embed.src.includes("/media/"));
    await outbox.settle();
  });

  test("likes, unlikes, and replies", async () => {
    const target = findPost((await api.read<ThreadsPage>("/feed?threads=1")).data.items.map((item) => item.post), first)!;
    await outbox.add(await composeLike(me.fid, me.network, target, true));
    await outbox.add(await composePost(me.fid, me.network, { text: "And a reply", pictures: [], parent: target }, members));
    assert.deepEqual((await outbox.flush()).refused, []);
    const after = findPost((await as(bob).feed()).posts, first)!;
    assert.deepEqual([after.likes, after.replies], [1, 1]);
    await outbox.settle();
    await outbox.add(await composeLike(me.fid, me.network, { ...target, liked: true }, false));
    await outbox.flush();
    assert.equal(findPost((await as(bob).feed()).posts, first)!.likes, 0);
    await outbox.settle();
  });

  test("keeps what it signed while there's no connection, and sends it when there is", async () => {
    online = false;
    const waiting = await composePost(me.fid, me.network, { text: "Written offline", pictures: [] }, members);
    await outbox.add(waiting);
    assert.deepEqual(await outbox.flush(), { changed: false, refused: [], offline: true });
    assert.deepEqual((await outbox.list()).map((each) => [each.id, each.sent ?? false]), [[waiting.id, false]]);
    // A new outbox over the same store, as after closing the tab: the message is still there.
    online = true;
    assert.deepEqual(await new Outbox(store, api).flush(), { changed: true, refused: [], offline: false });
    assert.ok(findPost((await as(alice).feed()).posts, waiting.id));
    assert.deepEqual((await outbox.list()).map((each) => each.sent), [true]);
    assert.equal((await outbox.settle()).length, 0);
  });

  test("drops what the network refuses, and says why", async () => {
    const theirs = (await as(alice).feed()).posts.find((post) => post.fid === alice.fid) ?? { hash: await as(alice).post({ text: "Alice's own" }), fid: alice.fid };
    await outbox.add(await composeRemoval(me.fid, me.network, theirs as Post));
    const flushed = await outbox.flush();
    assert.equal(flushed.refused.length, 1);
    assert.equal((await outbox.list()).length, 0);
    await outbox.add(await composeRemoval(me.fid, me.network, { hash: first, fid: me.fid } as Post));
    assert.deepEqual((await outbox.flush()).refused, []);
    assert.equal(findPost((await as(alice).feed()).posts, first), undefined);
    await outbox.settle();
  });

  test("finds the links a post carries", () => {
    assert.deepEqual(linksIn("See https://a.example/x, https://b.example/y. And https://c.example and http://plain.example"), ["https://a.example/x", "https://b.example/y"]);
    assert.deepEqual(linksIn("Twice https://a.example https://a.example"), ["https://a.example"]);
    assert.deepEqual(linksIn(`Too long https://a.example/${"x".repeat(300)}`), []);
  });
});

describe("Settings from a browser", () => {
  // As erin, who nothing else in this file signs in, since she leaves at the end.
  const store = memoryStore();
  const api = new Api(store, send);

  test("changes a name, a bio and a picture, and goes back to the Farcaster picture", async () => {
    assert.equal(await scanIn(api, store, erin), "approved");
    const saved = (await api.request<Member>("PATCH", "/me", { displayName: "Erin from the web", bio: "Typed on a computer." })).data;
    assert.equal(saved.displayName, "Erin from the web");
    const seen = (await as(alice).members()).find((member) => member.fid === erin.fid)!;
    assert.deepEqual([seen.displayName, seen.bio], ["Erin from the web", "Typed on a computer."]);

    const image = (await api.request<UploadedImage>("POST", "/media", TEST_PNG, { "content-type": "image/png" })).data;
    const pictured = (await api.request<Member>("PATCH", "/me", { avatar: image.id })).data;
    assert.ok(pictured.ownAvatar && pictured.avatar?.includes(`/media/${image.id}/`), JSON.stringify(pictured));
    assert.equal(pictured.displayName, "Erin from the web", "a picture alone leaves the name");
    assert.equal((await api.request<Member>("PATCH", "/me", { avatar: "farcaster" })).data.ownAvatar, false);

    const long = api.request("PATCH", "/me", { displayName: "x".repeat(33) });
    await assert.rejects(long, (error) => error instanceof ApiError && error.status === 400);
  });

  test("tells the admin alone where the network is managed, and that's a link, not a way in", async () => {
    assert.equal((await api.read<NetworkInfo>("/network")).data.manage, undefined, "a member");
    assert.equal((await as(alice).network()).manage, CONSOLE, "the admin's app");
    const admin = new Api(memoryStore(), send);
    assert.equal(await scanIn(admin, memoryStore(), alice, "Safari on Mac"), "approved");
    const network = (await admin.read<NetworkInfo>("/network")).data;
    assert.deepEqual([network.manage, network.you.role], [CONSOLE, "admin"]);
    // The admin's browser is still a member's session: no link into the admin pages, and no admin routes.
    for (const path of ["/admin-link", "/admin/invites"]) {
      await assert.rejects(admin.request(path === "/admin-link" ? "POST" : "GET", path), (error) => error instanceof ApiError && error.status === 403, path);
    }
  });

  test("leaves, which ends this browser's key and the phone's, and takes their posts", async () => {
    const me = (await store.get<Identity>("identity"))!;
    const outbox = new Outbox(store, api);
    await outbox.add(await composePost(me.fid, me.network, { text: "Before I go", pictures: [] }, []));
    assert.deepEqual((await outbox.flush()).refused, []);
    assert.equal((await api.request("POST", "/leave")).status, 204);
    await assert.rejects(api.request("GET", "/network"), (error) => error instanceof ApiError && error.status === 401);
    assert.equal(await openSession(api, store, me), "refused", "its key is ended, so another tab says it's signed out");
    assert.ok(!(await as(alice).members()).some((member) => member.fid === erin.fid));
    assert.ok(!(await as(alice).feed()).posts.some((post) => post.fid === erin.fid));
    // The person who runs the network can't.
    await assert.rejects(as(alice).leave(), /can't leave/);
  });
});

describe("what's waiting, drawn at once", () => {
  const post = (hash: string, fid: number, extra: Partial<Post> = {}): Post =>
    ({ hash, fid, time: 100, text: hash, mentions: [], parent: null, parentFid: null, embeds: [], replies: 0, likes: 0, liked: false, deleted: false, ...extra });
  const feed: ThreadsPage = { items: [{ post: post("a", 1, { likes: 2 }), replies: [post("a1", 2, { parent: "a", parentFid: 1 })], more: false }, { post: post("b", 2), replies: [], more: false }], joins: [], next: null };
  const pending = (kind: Pending["kind"], id: string, extra: Partial<Pending> = {}): Pending => ({ id, kind, bytes: new Uint8Array(), time: 200, ...extra });

  test("in the feed", () => {
    const drawn = feedWith(feed, [
      pending("post", "new", { post: post("new", 9) }),
      pending("like", "l", { target: "a" }),
      pending("post", "r", { post: post("r", 9, { parent: "a1", parentFid: 2 }), target: "a1" }),
      pending("remove", "d", { target: "b" }),
    ]);
    assert.deepEqual(drawn.items.map((item) => item.post.hash), ["new", "a"], "the new post first, and the deleted one gone");
    assert.deepEqual([drawn.items[1]!.post.liked, drawn.items[1]!.post.likes, drawn.items[1]!.replies[0]!.replies], [true, 3, 1]);
    assert.equal(feedWith(feed, []), feed);
    // Once a read has the post, it isn't drawn twice; and a like already there isn't counted twice.
    const read: ThreadsPage = { ...feed, items: [{ post: post("new", 9), replies: [], more: false }, { post: post("a", 1, { likes: 3, liked: true }), replies: [], more: false }] };
    const again = feedWith(read, [pending("post", "new", { post: post("new", 9), sent: true }), pending("like", "l", { target: "a", sent: true })]);
    assert.deepEqual(again.items.map((item) => [item.post.hash, item.post.likes]), [["new", 0], ["a", 3]]);
  });

  test("in a post's pane", () => {
    const thread: Thread = { post: post("a", 1), replies: [post("a1", 2, { parent: "a", parentFid: 1 })] };
    const drawn = threadWith(thread, [
      pending("post", "r", { post: post("r", 9, { parent: "a1", parentFid: 2 }), target: "a1" }),
      pending("post", "elsewhere", { post: post("elsewhere", 9, { parent: "zzz", parentFid: 3 }), target: "zzz" }),
      pending("unlike", "u", { target: "a" }),
      pending("remove", "d", { target: "a1" }),
    ]);
    assert.deepEqual(drawn.replies.map((reply) => [reply.hash, reply.deleted]), [["a1", true], ["r", false]]);
    assert.equal(drawn.post.replies, 0, "a reply to a reply counts on that reply");
    assert.equal(drawn.replies[0]!.replies, 1);
  });
});

describe("the feed's rows", () => {
  const post = (hash: string, fid: number, time: number, parentFid: number | null = null): Post =>
    ({ hash, fid, time, text: hash, mentions: [], parent: parentFid ? "p" : null, parentFid, embeds: [], replies: 0, likes: 0, liked: false, deleted: false });

  test("stack each conversation, with Show more in its place", () => {
    const page: ThreadsPage = {
      items: [
        { post: post("a", 1, 100), replies: [post("a1", 2, 400, 1), post("a2", 3, 500, 2)], more: true },
        { post: post("b", 2, 300), replies: [], more: false },
      ],
      joins: [],
      next: null,
    };
    const rows = feedRows(page).map((row) => (row.kind === "post" ? `${row.post.hash}${row.above ? "^" : ""}${row.below ? "v" : ""}${row.replyingTo ? `>${row.replyingTo}` : ""}${row.last ? "." : ""}` : "more"));
    assert.deepEqual(rows, ["av", "more", "a1^v", "a2^>2.", "b."]);
  });
});

describe("what a reply answers, above it in its pane", () => {
  const post = (hash: string, parent: string | null = null): Post =>
    ({ hash, fid: 1, time: 100, text: hash, mentions: [], parent, parentFid: parent ? 1 : null, root: parent ? "R" : null, embeds: [], replies: 0, likes: 0, liked: false, deleted: false });
  const shown = (above: ReturnType<typeof aboveReply>) => above.map((each) => (each.kind === "more" ? "..." : each.post.hash));
  // R, with a<R, b<a, c<b, d<c, and x<R beside them.
  const conversation: Thread = { post: post("R"), replies: [post("a", "R"), post("x", "R"), post("b", "a"), post("c", "b"), post("d", "c")] };

  test("is the conversation's post, then the parent, with Show more for a longer chain", () => {
    assert.deepEqual(shown(aboveReply(post("R"), conversation)), [], "a post answers nothing");
    assert.deepEqual(shown(aboveReply(post("a", "R"), conversation)), ["R"]);
    assert.deepEqual(shown(aboveReply(post("b", "a"), conversation)), ["R", "a"]);
    assert.deepEqual(shown(aboveReply(post("d", "c"), conversation)), ["R", "...", "c"]);
    assert.deepEqual(shown(aboveReply(post("d", "c"), conversation, true)), ["R", "a", "b", "c"], "Show more fills in the rest");
  });

  test("waits for the conversation, and shows its post when the parent isn't in it", () => {
    assert.deepEqual(shown(aboveReply(post("b", "a"), null)), []);
    assert.deepEqual(shown(aboveReply(post("z", "gone"), conversation)), ["R"]);
    assert.equal(conversationOf(post("b", "a")), "R");
    assert.equal(conversationOf(post("R")), null);
    assert.equal(conversationOf({ ...post("b", "a"), root: undefined }), "a", "a network from before roots: its parent");
  });
});

describe("Activity's lines", () => {
  test("who liked it, by name up to three, as the iPhone says it", () => {
    assert.equal(peopleNames(["sam"], 1), "sam");
    assert.equal(peopleNames(["sam", "ava"], 2), "sam and ava");
    assert.equal(peopleNames(["sam", "ava", "jules"], 3), "sam, ava, and jules");
    assert.equal(peopleNames(["sam", "ava", "jules"], 12), "sam, ava, and 10 others");
    assert.equal(peopleNames(["sam", "ava"], 3), "sam, ava, and 1 other", "a liker the page left out");
    assert.equal(peopleNames(["sam"], 2), "sam and 1 other");
  });

  const post = (hash: string, time: number): Post =>
    ({ hash, fid: 2, time, text: hash, mentions: [], parent: null, parentFid: null, embeds: [], replies: 0, likes: 0, liked: false, deleted: false });

  test("put a browser that signed in among the rest by when, and leave this browser out", () => {
    const page: ActivityPage = {
      items: [
        { kind: "like", post: post("liked", 100), parent: null, likers: [{ fid: 3, username: "sam" }], count: 1, time: 500 },
        { kind: "mention", post: post("said", 300), parent: null },
      ],
      next: null,
      browsers: [
        { key: "0xnew", label: "Safari on Mac", added: 600, ended: null },
        { key: "0xown", label: "Chrome on Mac", added: 400, ended: null },
        { key: "0xold", label: "Firefox on Windows", added: 200, ended: 250 },
      ],
    };
    const drawn = activityLines(page, "0xown").map((line) => ("browser" in line ? line.browser.label : "item" in line ? line.item.post.hash : "joins"));
    assert.deepEqual(drawn, ["Safari on Mac", "liked", "said", "Firefox on Windows"]);
    assert.deepEqual(activityLines({ items: page.items, next: null }, "0xown").map((line) => line.at), [500, 300], "a network that sends none");
  });

  test("put who joined among the rest by when, joins with nothing between them on one line", () => {
    const join = (username: string, time: number): FeedJoin => ({ fid: time, username, avatar: null, time });
    const page: ActivityPage = {
      items: [
        { kind: "like", post: post("liked", 100), parent: null, likers: [{ fid: 3, username: "sam" }], count: 1, time: 500 },
        { kind: "mention", post: post("said", 300), parent: null },
      ],
      next: null,
      joins: [join("new", 600), join("mid2", 360), join("mid", 350), join("old", 50)],
    };
    const drawn = activityLines(page, "0xown").map((line) => ("joins" in line ? line.joins.map((each) => each.username).join("+") : "browser" in line ? line.browser.label : line.item.post.hash));
    assert.deepEqual(drawn, ["new", "liked", "mid2+mid", "said", "old"]);
    const split = activityLines(page, "0xown", 355).map((line) => ("joins" in line ? line.joins.map((each) => each.username).join("+") : "item" in line ? line.item.post.hash : ""));
    assert.deepEqual(split, ["new", "liked", "mid2", "mid", "said", "old"], "a new join and one seen before don't share a line");
  });

  test("show a post's words, or what it has when it has none, and a picture's for its own", () => {
    const image = (name: string) => ({ type: "image" as const, url: name, width: 64, height: 48, src: `${name}.display`, full: `${name}.original` });
    const link = { type: "link" as const, url: "https://www.example.org/closures" };
    const quote = { type: "post" as const, hash: "0xq", post: null };
    const bare = { ...post("", 100), text: " \n" };
    const HOST = "cabin.example";
    assert.equal(postLine(post("said", 100), HOST), "said");
    assert.equal(postLine({ ...bare, embeds: [image("cat"), image("dog")] }, HOST), "", "pictures say it");
    assert.equal(firstPicture({ ...bare, embeds: [quote, image("cat"), image("dog")] })?.src, "cat.display");
    assert.equal(firstPicture(post("said", 100)), undefined);
    assert.equal(postLine({ ...bare, embeds: [image("cat"), link] }, HOST), "example.org/closures", "a link over its picture");
    assert.equal(postLine({ ...bare, embeds: [quote] }, HOST), "Quoted post");
    assert.deepEqual([postLine(bare, HOST), postLine({ ...bare, parent: "0xp" }, HOST)], ["Post", "Reply"]);
  });

  test("leave a quoted post's link off the end of the text, where its card says it", () => {
    const HOST = "cabin.example";
    const hash = `0x${"ab".repeat(20)}`;
    const url = `https://${HOST}/p/${hash}`;
    const quoted = post("first", 50);
    const pasted = { type: "link" as const, url, post: { ...quoted, hash } };
    const quote = { type: "post" as const, hash, post: { ...quoted, hash } };
    const says = (text: string, ...embeds: Post["embeds"]) => shownText({ ...post("", 100), text, embeds }, HOST);
    assert.equal(says(`New for @feedback\n\n${url}`, pasted), "New for @feedback");
    assert.equal(says(`look ${url.replace("ab", "AB")} \n`, quote), "look", "a quote from the iPhone, in any case");
    assert.equal(says(url, pasted), "", "only the link");
    assert.equal(says(`${url} is the one`, pasted), `${url} is the one`, "a link in the middle stays");
    assert.equal(says(`see ${url}.`, pasted), `see ${url}.`, "and one with a full stop after it");
    assert.equal(says(`see ${url}`, { type: "link", url, post: null }), "see", "a deleted post's card says so");
    assert.equal(says(`see ${url}`, { type: "link", url }), `see ${url}`, "a network before quotes sends no card");
    assert.equal(says(`see https://other.example/p/${hash}`, quote), `see https://other.example/p/${hash}`, "another network's post");
    const before = `https://before.example/p/${hash}`;
    assert.equal(says(`see ${before}`, { type: "link", url: before, post: { ...quoted, hash } }), "see", "the address a network had before it moved, which it sent a post for");
    assert.equal(says(`see ${before}`, { type: "link", url: before }), `see ${before}`, "and not without that post");
    assert.equal(says(`see ${before}`, pasted), `see ${before}`, "nor with a card for another link");
    assert.equal(says(`see https://${HOST}/p/0x${"cd".repeat(20)}`, quote), `see https://${HOST}/p/0x${"cd".repeat(20)}`, "another post");
    assert.equal(postLine({ ...post("", 100), text: url, embeds: [pasted] }, HOST), "Quoted post");
    assert.equal(postLine({ ...post("", 100), text: `nice ${url}`, embeds: [pasted] }, HOST), "nice");
  });

  test("a link at the end is left out when its card shows", () => {
    const HOST = "cabin.example";
    const page = "https://x.com/someone/status/1";
    const card = { type: "link" as const, url: page, preview: { title: "Someone (@someone) on X", description: "Hello" } };
    const says = (text: string, ...embeds: Post["embeds"]) => shownText({ ...post("", 100), text, embeds }, HOST);
    assert.equal(says(page, card), "", "only the link");
    assert.equal(says(`Look at this\n\n${page} `, card), "Look at this");
    assert.equal(says("see x.com/someone/status/1", card), "see", "typed without https, as an app sends it with");
    assert.equal(says(`${page} is the one`, card), `${page} is the one`, "a link in the middle stays");
    assert.equal(says(`see ${page}.`, card), `see ${page}.`, "and one with a full stop after it");
    assert.equal(says(`see ${page}`, { type: "link", url: page, preview: null }), `see ${page}`, "no card, so the link is all there is");
    assert.equal(says(`see ${page}`, { type: "link", url: page }), `see ${page}`);
    assert.equal(says(`see ${page}`, { type: "link", url: page, preview: { description: "Hello" } }), `see ${page}`, "a card needs a title");
    assert.equal(says(`see ${page}?s=20`, card), `see ${page}?s=20`, "a card for another link");
    const other = { type: "link" as const, url: "https://example.com/menu", preview: { title: "Menu" } };
    assert.equal(says(`two https://example.com/menu ${page}`, other, card), "two", "both cards' links");
    assert.equal(says(`two https://example.com/menu ${page}`, card), "two https://example.com/menu", "only the one with a card");
    const hash = `0x${"ab".repeat(20)}`;
    const quote = { type: "post" as const, hash, post: { ...post("first", 50), hash } };
    assert.equal(says(`https://${HOST}/p/${hash} ${page}`, quote, card), "", "a quote and a card");
    assert.equal(postLine({ ...post("", 100), text: page, embeds: [card] }, HOST), "x.com/someone/status/1", "Activity names the link");
    assert.equal(postLine({ ...post("", 100), text: `https://${HOST}/p/${hash} ${page}`, embeds: [quote, card] }, HOST), "Quoted post");
    assert.equal(postLine({ ...post("", 100), text: `nice ${page}`, embeds: [card] }, HOST), "nice");
  });
});

describe("small things", () => {
  test("times read short", () => {
    const now = Date.UTC(2026, 10, 25, 12) / 1000;
    assert.deepEqual([0, 59, 60, 3599, 3600, 86399].map((seconds) => ago(now - seconds, now)), ["now", "now", "1m", "59m", "1h", "23h"]);
    assert.match(ago(now - 2 * 86400, now), /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)$/);
    assert.match(ago(now - 30 * 86400, now), /^Oct 2[5-6]$/);
  });

  test("a browser names itself", () => {
    assert.equal(browserName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"), "Chrome on Mac");
    assert.equal(browserName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15"), "Safari on Mac");
    assert.equal(browserName("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0"), "Firefox on Windows");
    assert.equal(browserName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0"), "Edge on Windows");
    assert.equal(browserName("curl/8"), "A browser");
  });

  test("a member with no photo has a picture made from their name, at every size (picture-vectors.json)", () => {
    assert.deepEqual(pictureLook("Ada", 1002, 40), { letter: "A", style: { backgroundImage: "linear-gradient(135deg, #41D2A9, #276891)", fontSize: "17px" } });
    assert.deepEqual([24, 32, 40, 64].map((size) => pictureLook("dwr", 3, size).style.fontSize), ["10px", "13px", "17px", "27px"]);
    assert.deepEqual(pictureLook("", 1000000000001, 32), { letter: "1", style: { backgroundImage: "linear-gradient(135deg, #D2B341, #539127)", fontSize: "13px" } });
  });
});

describe("what's new in the Fatline apps, in Activity's and What's New's words", () => {
  const update = (id: number, platforms: FatlineUpdate["platforms"], build: number | null, headline: string, line = ""): FatlineUpdate =>
    ({ id, platforms, build, headline, line, posted: 1795899000 + id });
  const notifications = update(3, ["iphone"], 36, "Pick your notifications", "Twice a day, all posts, or just replies.");
  const pictures = update(2, ["iphone", "web"], 36, "Whole pictures", "One picture shows uncropped, as on X.");
  const settings = update(1, ["web"], null, "Settings on the web", "Edit your profile, or leave, from a computer.");
  const replies = update(0, ["web"], null, "Replies in context");

  test("What's New's small line is the build and day, or just the day, and never the platform", () => {
    assert.equal(updateMeta(notifications), `Build 36 · ${shortDay(notifications.posted)}`);
    assert.equal(updateMeta(pictures), `Build 36 · ${shortDay(pictures.posted)}`);
    assert.equal(updateMeta(settings), shortDay(settings.posted));
  });

  test("Activity's row is What's new and the headline alone, never the line", () => {
    assert.deepEqual(updateRow(notifications), { lead: "What’s new: ", headline: "Pick your notifications" });
    assert.deepEqual(updateRow(replies), { lead: "What’s new: ", headline: "Replies in context" });
  });
});

describe("how often a tab left open checks", () => {
  const used = 1_800_000_000_000;

  test("each minute while the app was used in the last five", () => {
    assert.equal(due(used + TICK_MS, used, used), true);
    assert.equal(due(used + IDLE_AFTER_MS - 1, used, used + 4 * TICK_MS), true);
  });

  test("every five once it's left alone, the tick a hair early or late", () => {
    const checked = used + IDLE_AFTER_MS;
    assert.equal(due(used + 6 * TICK_MS, used, checked), false);
    assert.equal(due(used + 9 * TICK_MS, used, checked), false);
    assert.equal(due(used + 10 * TICK_MS - 2_000, used, checked), true);
  });

  test("using it again after five minutes checks at once", () => {
    assert.equal(returns(used + 2 * TICK_MS, used), false);
    assert.equal(returns(used + IDLE_AFTER_MS, used), true);
  });
});

describe("a reply to a story's time left", () => {
  test("hours rounded, then minutes, then nothing once it's ended", async () => {
    const { goneIn } = await import("../web/src/lib/time.ts");
    assert.equal(goneIn(undefined, 1000), "");
    assert.equal(goneIn(1000 + 3 * 3600 - 10, 1000), "gone in 3h");
    assert.equal(goneIn(1000 + 40 * 60, 1000), "gone in 40m");
    assert.equal(goneIn(1000 + 20, 1000), "gone in 1m");
    assert.equal(goneIn(1000, 1000), "");
  });
});
