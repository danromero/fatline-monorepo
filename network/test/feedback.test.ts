import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, describe, test } from "node:test";
import { TEST_PNG } from "../client/local.ts";
import type { ActivityItem, Post, PostEmbed } from "../src/protocol/api.ts";
import { toHex } from "../src/protocol/protobuf.ts";
import { open } from "../src/protocol/push.ts";
import type { Note } from "../src/protocol/push.ts";
import { alice, bob, carol, erin, now, rejects, useCabin } from "./fixtures.ts";
import { FakeRelay } from "./relay.ts";

/**
 * Feedback: posts that say @feedback, copied for the admin and liked as the receipt, and the admin's one
 * reply once a fix is out. Against the real Worker on a local D1, with a network of this file's own.
 */

const relay = new FakeRelay();
await relay.start();
after(() => relay.stop());

// COST_HEADERS for /__test/hourly, which collects pictures nothing uses any more, and for the console's calls.
const fixture = useCabin({ COST_HEADERS: "1", PUSH_RELAYS: relay.url });
const { as } = fixture;

/** The receipt's liker, as apps get it in activity. */
const FEEDBACK = { fid: 0, username: "feedback" };

const likesOn = async (hash: string) => (await as(bob).thread(hash)).post.likes;
const receipts = async (person = bob) => ((await as(person).activity(undefined, { likes: true })).items as ActivityItem[])
  .flatMap((item) => (item.kind === "like" && item.likers.some((liker) => liker.fid === 0) ? [item] : []));

describe("feedback", () => {
  let cookie = "";
  let csrf = "";

  async function signInToAdminPages() {
    const link = new URL(await as(alice).adminLink());
    const response = await fixture.network.fetch(link.pathname + link.search, { redirect: "manual" });
    cookie = (response.headers.get("set-cookie") ?? "").split(";")[0]!;
  }

  async function page(path: string) {
    const response = await fixture.network.fetch(path, { headers: { cookie }, redirect: "manual" });
    const html = await response.text();
    csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? csrf;
    return { status: response.status, html, csp: response.headers.get("content-security-policy") ?? "" };
  }

  async function submit(path: string, fields: Record<string, string> = {}) {
    const response = await fixture.network.fetch(path, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded", origin: `http://${fixture.network.host}` },
      body: new URLSearchParams({ csrf, ...fields }).toString(),
    });
    return { status: response.status, location: response.headers.get("location") ?? "" };
  }

  test("off by default: @feedback is plain text, with no copy and no like", async () => {
    await signInToAdminPages();
    assert.equal((await as(bob).network()).feedback, false);
    const hash = await as(bob).post({ text: "@feedback is this on?" });
    assert.equal(await likesOn(hash), 0);
    assert.deepEqual(await receipts(), []);
    const { html } = await page("/admin/feedback");
    assert.match(html, /Feedback is off\. Turn it on/);
    assert.match(html, /Nothing new\./);
  });

  let root = "";
  let reply = "";
  let full = "";

  test("on, a reply that starts with @feedback is copied with the post above it and its picture, and liked as feedback", async () => {
    assert.equal((await as(alice).updateSettings({ feedback: true })).feedback, true);
    assert.equal((await as(bob).network()).feedback, true);
    const picture = await as(carol).uploadImage(TEST_PNG, "image/png");
    root = await as(carol).post({ text: "Photos from Sunday", embeds: [{ url: picture.url }] });
    full = ((await as(carol).thread(root)).post.embeds[0] as Extract<PostEmbed, { type: "image" }>).full;
    reply = await as(bob).reply({ fid: carol.fid, hash: root }, { text: "@feedback The feed jumps to the top after I close a photo" });

    const thread = await as(bob).thread(root);
    const saved = thread.replies.find((post) => post.hash === reply)!;
    assert.deepEqual([saved.likes, saved.liked], [1, false], "one like, and not bob's");
    const [receipt] = await receipts();
    assert.ok(receipt);
    assert.equal(receipt.post.hash, reply);
    assert.deepEqual(receipt.likers, [FEEDBACK]);
    assert.deepEqual((await as(carol).likers(reply)).likers.map((liker) => [liker.fid, liker.username, liker.avatar]), [[0, "feedback", null]],
      "Liked by names feedback, which has no member row");

    const { html, csp } = await page("/admin/feedback");
    assert.match(html, /<a href="\/admin\/feedback" class="here"[^>]*>Feedback<span class="count">1<\/span>/);
    assert.match(html, /<strong>@bob<\/strong>/);
    assert.match(html, /@feedback The feed jumps to the top after I close a photo/);
    assert.match(html, /Conversation, 1 post above/);
    assert.match(html, /<strong>@carol<\/strong>/);
    assert.match(html, /Photos from Sunday/);
    assert.match(html, new RegExp(`/media/${picture.id}/thumb\\?`));
    assert.match(html, /Copy for Claude/);
    assert.match(html, /## 1\. @bob, /, "the Markdown to copy");
    assert.match(csp, /script-src 'sha256-[A-Za-z0-9+/=]+'/, "the page's one script, by its hash");
  });

  test("sending the same bytes again saves nothing new, and a quoted post comes with its quote", async () => {
    const quote = await as(erin).post({ text: "@feedback same as this", embeds: [{ post: { fid: carol.fid, hash: root } }] });
    const { html } = await page("/admin/feedback");
    assert.equal(html.match(/<article class="feedback"[ >]/g)?.length, 2);
    assert.match(html, /Conversation, 1 quoted/);
    assert.match(html, /quoted<\/span>/);
    assert.equal(await likesOn(quote), 1);

    // A link to a post here comes along as a quote too, as apps show it.
    const linked = await as(bob).post({ text: "@feedback like this one", embeds: [{ url: `https://${fixture.network.host}/p/${root}` }] });
    const { html: after } = await page("/admin/feedback");
    assert.equal(after.match(/Conversation, 1 quoted/g)?.length, 2);
    assert.equal(await likesOn(linked), 1);
  });

  test("@feedback inside a word or an address isn't feedback", async () => {
    for (const text of ["mail me at someone@feedback.example", "#@feedbacks", "@feedback-loop is a band"]) {
      const hash = await as(bob).post({ text });
      assert.equal(await likesOn(hash), 0, text);
    }
  });

  test("only a post that starts with @feedback is feedback, not one that mentions it later", async () => {
    for (const text of ["thanks @feedback!", "lol @feedback is my favorite member", "The feed jumps @feedback"]) {
      const hash = await as(bob).post({ text });
      assert.equal(await likesOn(hash), 0, text);
    }
    const spaced = await as(bob).post({ text: "\n  @FEEDBACK the badge stays after I read everything" });
    assert.equal(await likesOn(spaced), 1);
    // The tests after this one count the copies, so this one goes.
    await page("/admin/feedback");
    assert.equal((await submit(`/admin/feedback/${spaced}/delete`)).location, "/admin/feedback?message=feedback-deleted");
  });

  test("the copy outlives its own post, but not the other members' posts above it or quoted", async () => {
    await as(bob).remove(reply);
    const { html: kept } = await page("/admin/feedback");
    assert.match(kept, /@feedback The feed jumps to the top after I close a photo/);
    assert.match(kept, /Gone from the network since [A-Z][a-z]{2} \d{1,2}\. This is the saved copy\./);
    assert.match(kept, /Photos from Sunday/, "carol's post is still up, so it's still in the copy");
    assert.equal((await fetch(full)).status, 200);

    await as(carol).remove(root);
    const { html } = await page("/admin/feedback");
    assert.match(html, /@feedback The feed jumps to the top after I close a photo/, "bob's own post stays");
    assert.doesNotMatch(html, /Photos from Sunday/, "carol's goes from every copy: above bob's, and quoted in erin's and bob's");
    assert.equal(html.match(/<div class="meta">Deleted\.<\/div>/g)?.length, 3);
    const picture = /\/media\/([A-Za-z0-9_-]{22})\//.exec(full)![1]!;
    assert.ok(!html.includes(picture), "and its picture");
    await fixture.network.fetch(`/__test/hourly?at=${now()}`, { method: "POST" });
    assert.equal((await fetch(full)).status, 404, "which the next cleanup takes, since no copy uses it now");
  });

  test("a picture in the post that said @feedback stays with its copy, and goes with it", async () => {
    const picture = await as(erin).uploadImage(TEST_PNG, "image/png");
    const hash = await as(erin).post({ text: "@feedback this picture looks wrong", embeds: [{ url: picture.url }] });
    const link = ((await as(erin).thread(hash)).post.embeds[0] as Extract<PostEmbed, { type: "image" }>).full;
    await as(erin).remove(hash);
    await fixture.network.fetch(`/__test/hourly?at=${now()}`, { method: "POST" });
    assert.equal((await fetch(link)).status, 200, "the copy still uses it");
    await page("/admin/feedback");
    assert.equal((await submit(`/admin/feedback/${hash}/delete`)).location, "/admin/feedback?message=feedback-deleted");
    await fixture.network.fetch(`/__test/hourly?at=${now()}`, { method: "POST" });
    assert.equal((await fetch(link)).status, 404);
  });

  test("the admin tags, closes, reopens, notes, and deletes, and the tab counts what's new", async () => {
    const id = /action="\/admin\/feedback\/(0x[0-9a-f]{40})\/done"/g;
    const posts = [...(await page("/admin/feedback")).html.matchAll(id)].map((match) => match[1]!);
    assert.equal(posts.length, 3);
    // Newest first: bob's link, erin's quote, then bob's reply.
    const [link, copy, bobs] = posts as [string, string, string];
    assert.equal((await submit(`/admin/feedback/${link}/delete`)).location, "/admin/feedback?message=feedback-deleted");

    assert.deepEqual(await submit(`/admin/feedback/${bobs}/tag`, { tag: "bug" }), { status: 303, location: "/admin/feedback?message=saved" });
    assert.match((await page("/admin/feedback?show=bugs")).html, /<option value="bug" selected>Bug<\/option>/);
    assert.equal((await submit(`/admin/feedback/${bobs}/tag`, { tag: "nonsense" })).location, "/admin/feedback?error=bad-tag");

    assert.equal((await submit(`/admin/feedback/${bobs}/note`, { note: "Only after a photo, not a video.", show: "bugs" })).location,
      "/admin/feedback?show=bugs&message=saved");
    assert.match((await page("/admin/feedback")).html, /<strong>Note:<\/strong> Only after a photo, not a video\./);
    assert.equal((await submit(`/admin/feedback/${bobs}/note`, { note: "x".repeat(301) })).location, "/admin/feedback?error=note-too-long");

    assert.equal((await submit(`/admin/feedback/${bobs}/done`)).location, "/admin/feedback?message=resolved");
    let html = (await page("/admin/feedback")).html;
    assert.equal(html.match(/<article class="feedback"[ >]/g)?.length, 1, "New shows only what's new");
    assert.match(html, /Feedback<span class="count">1<\/span>/);
    assert.match((await page("/admin/feedback?show=done")).html, /Back to New/);
    assert.equal((await submit(`/admin/feedback/${bobs}/reopen`)).location, "/admin/feedback?message=reopened");
    assert.equal((await submit(`/admin/feedback/${copy}/wont`)).location, "/admin/feedback?message=marked-wont");
    html = (await page("/admin/feedback?show=all")).html;
    assert.match(html, /Won't do [A-Z][a-z]{2} \d{1,2}/);

    assert.equal((await submit(`/admin/feedback/${bobs}/delete`)).location, "/admin/feedback?message=feedback-deleted");
    assert.equal((await submit(`/admin/feedback/${copy}/delete`)).location, "/admin/feedback?message=feedback-deleted");
    assert.doesNotMatch((await page("/admin/feedback?show=all")).html, /The feed jumps/);
    assert.equal((await submit(`/admin/feedback/${bobs}/delete`)).location, "/admin/feedback?error=no-feedback");
    assert.match((await page("/admin/log")).html, /deleted feedback from @bob/);
  });

  test("20 copies a day per member, then posts are ordinary", async () => {
    // erin's quote was copied today, but the admin deleted that copy, so it doesn't count.
    const before = (await receipts(erin)).length;
    for (let index = 0; index < 20; index++) await as(erin).post({ text: `@feedback number ${index + 1}` });
    assert.equal((await receipts(erin)).length, before + 20, "the 20th of the day is copied");
    const over = await as(erin).post({ text: "@feedback one too many" });
    assert.equal(await likesOn(over), 0);
  });

  test("turning it off keeps what's saved and stops new copies", async () => {
    assert.equal((await as(alice).updateSettings({ feedback: false })).feedback, false);
    const hash = await as(bob).post({ text: "@feedback after it's off" });
    assert.equal(await likesOn(hash), 0);
    const { html } = await page("/admin/feedback?show=all");
    assert.match(html, /Feedback is off, so new posts aren't saved\. What's here stays\./);
    assert.match(html, /@feedback number 2\b/);

    // The admin pages' own form turns it back on.
    assert.match((await page("/admin/settings")).html, /name="feedback" value="off" checked/);
    assert.equal((await submit("/admin/settings", { name: "Cabin", retention: "forever", feedback: "on" })).location, "/admin/settings?message=saved");
    assert.equal((await as(bob).network()).feedback, true);
  });

  // MARK: Replies

  const SHOWS = "feedback-replies";
  const TEXT = "Live in build 35: tap Home again to go to the top. Thanks!";
  /** carol's post, bob's reply under it that said @feedback, and the admin's reply to that. */
  let top = "";
  let asked = "";
  let answer = "";
  let answeredAt = 0;

  /** `read` as bob's app with the feature, then as an older app without it. */
  async function both<T>(read: () => Promise<T>): Promise<[T, T]> {
    as(bob).features = SHOWS;
    try {
      const shown = await read();
      as(bob).features = "";
      return [shown, await read()];
    } finally {
      as(bob).features = "";
    }
  }

  const fromFeedback = (posts: Post[]) => posts.filter((post) => post.fid === 0);

  test("Fixed: marked on the tab, with its own filter, and credited in the Markdown", async () => {
    top = await as(carol).post({ text: "Tapping Home while I'm on it does nothing" });
    asked = await as(bob).reply({ fid: carol.fid, hash: top }, { text: "@feedback it should go back to the top" });
    assert.equal(await likesOn(asked), 1, "saved");
    assert.match((await page("/admin/feedback")).html, new RegExp(`action="/admin/feedback/${asked}/fixed"`));
    assert.equal((await submit(`/admin/feedback/${asked}/fixed`)).location, "/admin/feedback?message=marked-fixed");
    assert.doesNotMatch((await page("/admin/feedback")).html, /it should go back to the top/, "no longer new");
    const { html } = await page("/admin/feedback?show=fixed");
    assert.match(html, /<a href="\/admin\/feedback\?show=fixed" class="here"[^>]*>Fixed<span class="n">1<\/span>/);
    assert.match(html, /it should go back to the top/);
    assert.match(html, /Fixed [A-Z][a-z]{2} \d{1,2}<\/span>/);
    assert.match(html, new RegExp(`action="/admin/feedback/${asked}/reply"`));
    assert.match(html, /## 1\. @bob, [A-Z][a-z]{2} \d{1,2} · Fixed/);
  });

  test("a reply that's empty or too long is refused, and nothing is posted", async () => {
    assert.equal((await submit(`/admin/feedback/${asked}/reply`, { reply: "   " })).location, "/admin/feedback?error=empty-reply");
    assert.equal((await submit(`/admin/feedback/${asked}/reply`, { reply: "x".repeat(281) })).location, "/admin/feedback?error=reply-too-long");
    assert.equal((await submit(`/admin/feedback/${asked}/reply`, { reply: "back\u202ewards" })).location, "/admin/feedback?error=hidden-text");
    as(bob).features = SHOWS;
    assert.deepEqual(fromFeedback((await as(bob).thread(top)).replies), []);
    as(bob).features = "";
  });

  test("the reply posts under the post as feedback, unsigned, with its hash, marks it done, and is logged", async () => {
    const handle = "bob-phone".padEnd(22, "0");
    const key = crypto.getRandomValues(new Uint8Array(32));
    await as(bob).setPush({ relay: relay.url, handle, key: toHex(key), level: "replies" });
    // A second on from bob's, as it would be after a build goes out, so the feed's order doesn't come down to hashes.
    await new Promise((resolve) => setTimeout(resolve, 1000 * (1 - (Date.now() % 1000) / 1000) + 50));
    assert.equal((await submit(`/admin/feedback/${asked}/reply`, { reply: `  ${TEXT}\n` })).location, "/admin/feedback?message=feedback-replied");

    as(bob).features = SHOWS;
    const [reply] = fromFeedback((await as(bob).thread(top)).replies);
    as(bob).features = "";
    assert.ok(reply, "the reply is in the conversation");
    answer = reply.hash;
    answeredAt = reply.time;
    assert.deepEqual(
      { fid: reply.fid, text: reply.text, parent: reply.parent, parentFid: reply.parentFid, root: reply.root, mentions: reply.mentions, embeds: reply.embeds },
      { fid: 0, text: TEXT, parent: asked, parentFid: bob.fid, root: top, mentions: [], embeds: [] },
      "plain text, trimmed, under bob's reply, in carol's conversation",
    );
    assert.ok(!("message" in reply), "nothing signed it");
    const digest = createHash("sha256").update(`fatline feedback reply\n${asked}\n${answeredAt}\n${TEXT}`).digest("hex");
    assert.equal(answer, `0x${digest.slice(0, 40)}`);
    assert.ok(Math.abs(answeredAt - now()) < 60);

    // bob hears of it as of any reply, from feedback.
    const [sent] = await relay.next();
    assert.equal(sent!.handle, handle);
    const note = JSON.parse(new TextDecoder().decode((await open(key, sent!.sealed))!)) as Note;
    assert.deepEqual([note.kind, note.fid, note.username, note.text, note.post, note.thread], ["reply", 0, "feedback", TEXT, answer, top]);

    const { html } = await page("/admin/feedback?show=done");
    assert.match(html, new RegExp(`<strong>Replied as @feedback [A-Z][a-z]{2} \\d{1,2}:</strong> ${TEXT}`));
    assert.match(html, /Done [A-Z][a-z]{2} \d{1,2}<\/span>/);
    assert.match(html, new RegExp(`Replied as feedback: &quot;${TEXT}&quot;`), "and in the Markdown");
    assert.doesNotMatch((await page("/admin/feedback?show=fixed")).html, /it should go back to the top/);
    assert.match((await page("/admin/log")).html, /@alice replied to feedback from @bob/);
  });

  test("one reply an item: asking again is refused", async () => {
    assert.equal((await submit(`/admin/feedback/${asked}/reply`, { reply: "Again" })).location, "/admin/feedback?error=already-replied");
    as(bob).features = SHOWS;
    assert.equal(fromFeedback((await as(bob).thread(top)).replies).length, 1);
    as(bob).features = "";
  });

  test("only an app that says Fatline-Features: feedback-replies gets it: a thread, a post by hash, and reply counts", async () => {
    const [shown, hidden] = await both(() => as(bob).thread(top));
    assert.deepEqual(fromFeedback(shown.replies).map((post) => post.hash), [answer]);
    assert.deepEqual(fromFeedback(hidden.replies), []);
    const count = (thread: { replies: Post[] }) => thread.replies.find((post) => post.hash === asked)!.replies;
    assert.deepEqual([count(shown), count(hidden)], [1, 0], "bob's reply counts the answer only for an app that shows it");

    const [under, underHidden] = await both(() => as(bob).thread(asked));
    assert.deepEqual([under.post.replies, under.replies.map((post) => post.hash)], [1, [answer]]);
    assert.deepEqual([underHidden.post.replies, underHidden.replies], [0, []]);

    as(bob).features = SHOWS;
    assert.equal((await as(bob).thread(answer)).post.fid, 0);
    as(bob).features = "";
    await rejects(as(bob).thread(answer), 404);

    // A comma-separated list, any case, with spaces.
    as(bob).features = "something-else, Feedback-Replies ";
    assert.equal((await as(bob).thread(answer)).post.hash, answer);
    as(bob).features = "feedback-replies-v2";
    await rejects(as(bob).thread(answer), 404);
    as(bob).features = "";
  });

  test("feeds and Activity leave it out without the header", async () => {
    const [feed, feedHidden] = await both(() => as(bob).feed(undefined, { replies: true }));
    assert.deepEqual(fromFeedback(feed.posts).map((post) => post.hash), [answer]);
    assert.deepEqual(fromFeedback(feedHidden.posts), []);

    const [threads, threadsHidden] = await both(() => as(bob).threads());
    const item = (page: typeof threads) => page.items.find((entry) => entry.post.hash === top)!;
    assert.deepEqual(item(threads).replies.map((post) => post.hash), [asked, answer], "the newest reply, after its parent");
    assert.deepEqual(item(threadsHidden).replies.map((post) => post.hash), [asked]);

    const [activity, activityHidden] = await both(() => as(bob).activity(undefined, { likes: true, quotes: true }));
    const replies = (page: typeof activity) => page.items.filter((entry) => entry.kind === "reply" && entry.post.fid === 0);
    assert.equal(replies(activity).length, 1);
    assert.equal(replies(activity)[0]!.post.hash, answer);
    assert.equal(replies(activity)[0]!.parent?.hash, asked, "with bob's reply it answers");
    assert.deepEqual(replies(activityHidden), []);
  });

  test("members can like it, reply to it and quote it, and older apps see none of that under it", async () => {
    // Each signs a CastId with FID 0.
    await as(carol).like({ fid: 0, hash: answer });
    const answered = await as(carol).reply({ fid: 0, hash: answer }, { text: "Works for me now" });
    const quoting = await as(carol).post({ text: "This is how a fix should land", embeds: [{ post: { fid: 0, hash: answer } }] });
    const linking = await as(carol).post({ text: "Same", embeds: [{ url: `https://${fixture.network.host}/p/${answer}` }] });
    // A CastId naming FID 0 has to name a post from it.
    await rejects(as(carol).like({ fid: 0, hash: asked }), 400);

    const [shown, hidden] = await both(() => as(bob).thread(top));
    const reply = shown.replies.find((post) => post.hash === answer)!;
    assert.deepEqual([reply.likes, reply.replies], [1, 1]);
    assert.ok(shown.replies.some((post) => post.hash === answered));
    assert.ok(!hidden.replies.some((post) => post.hash === answered || post.hash === answer), "nor anything under it");

    // A quote of it, or a link to it, is a missing quote for an older app, which would hide the member's post over it.
    const [feed, feedHidden] = await both(() => as(bob).feed());
    const quoted = (posts: Post[], hash: string) => (posts.find((post) => post.hash === hash)!.embeds[0] as { post: Post | null }).post;
    assert.equal(quoted(feed.posts, quoting)?.hash, answer);
    assert.equal(quoted(feed.posts, linking)?.hash, answer);
    assert.equal(quoted(feedHidden.posts, quoting), null);
    assert.equal(quoted(feedHidden.posts, linking), null);
  });

  test("a member quoting it in feedback is saved, with it named feedback", async () => {
    const hash = await as(carol).post({ text: "@feedback more like this", embeds: [{ post: { fid: 0, hash: answer } }] });
    assert.equal(await likesOn(hash), 1);
    const { html } = await page("/admin/feedback");
    assert.match(html, /more like this/);
    assert.match(html, new RegExp(`<strong>@feedback</strong> <span class="meta">[A-Z][a-z]{2} \\d{1,2} · quoted</span>[\\s\\S]*?${TEXT}`));
  });

  test("the post gone: no reply, and it's still marked done", async () => {
    const gone = await as(carol).post({ text: "@feedback the badge stays after I read everything" });
    assert.equal((await submit(`/admin/feedback/${gone}/fixed`)).location, "/admin/feedback?message=marked-fixed");
    await as(carol).remove(gone);
    assert.equal((await submit(`/admin/feedback/${gone}/reply`, { reply: TEXT })).location, "/admin/feedback?message=feedback-gone");
    const { html } = await page("/admin/feedback?show=done");
    const item = html.split("<article").find((part) => part.includes(`id="f${gone}"`));
    assert.ok(item?.includes("the badge stays after I read everything"), "done");
    assert.ok(!item!.includes("Replied as"));
    as(carol).features = SHOWS;
    assert.equal(fromFeedback((await as(carol).feed(undefined, { replies: true })).posts).length, 1, "only the one reply, from before");
    as(carol).features = "";
  });

  test("the admin can delete the reply like any post, and the tab says it's gone", async () => {
    assert.equal((await submit(`/admin/posts/${answer}/delete`)).location, "/admin/reports?message=post-deleted");
    assert.match((await page("/admin/log")).html, /@alice deleted a post by @feedback/);
    assert.match((await page("/admin/feedback?show=done")).html, /<strong>Replied as @feedback\.<\/strong> The reply is gone from the network now\./);
    assert.equal((await submit(`/admin/feedback/${asked}/reply`, { reply: "Again" })).location, "/admin/feedback?error=already-replied");
  });
});
