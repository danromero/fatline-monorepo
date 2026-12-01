import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { TEST_PNG } from "../client/local.ts";
import type { Person } from "../client/local.ts";
import type { Story } from "../src/protocol/api.ts";
import { makeStory, MessageType, signMessage } from "../src/protocol/messages.ts";
import type { StoryDraft } from "../src/protocol/messages.ts";
import { fromHex, Protobuf } from "../src/protocol/protobuf.ts";
import { MAX_LIVE_STORIES, STORY_MARK } from "../src/protocol/text.ts";
import { alice, bob, carol, erin, findPost, now, rejects, useCabin } from "./fixtures.ts";

/** Stories (docs/NETWORK.md, Stories), on a network with STORIES=on. stories-off.test.ts has one without. */

const fixture = useCabin({ STORIES: "on" });
const { as } = fixture;

/** A story dated `ago` seconds back, so tests set its order and its end. */
async function storyAt(person: Person, draft: StoryDraft, ago: number) {
  const key = as(person).membership.networkKey;
  return as(person).submit(await makeStory(person.fid, draft, key, new Date((now() - ago) * 1000)));
}

/** A story body built by hand, so tests can send what makeStory would refuse. */
function storyBody(text: string, extra: (body: Protobuf) => void = () => {}, mark = STORY_MARK) {
  const body = new Protobuf();
  if (text !== "") body.string(4, text);
  extra(body);
  body.string(7, mark);
  return body.data;
}

function urlEmbed(url: string) {
  const embed = new Protobuf();
  embed.string(1, url);
  return embed.data;
}

function castId(fid: number, hash: string) {
  const id = new Protobuf();
  id.integer(1, fid);
  id.bytes(2, fromHex(hash)!);
  return id.data;
}

const people = async (person: Person) => (await as(person).stories()).people;
const allStories = async (person: Person): Promise<Story[]> => (await people(person)).flatMap((entry) => entry.stories);
const storyOf = async (person: Person, hash: string) => (await allStories(person)).find((story) => story.hash === hash);

describe("stories", () => {
  test("the network says it takes them", async () => {
    assert.equal((await as(bob).network()).stories, true);
  });

  test("a line, a picture, or both, in GET /stories, and never in the feed, threads, or a post's page", async () => {
    const line = await storyAt(bob, { text: "Swap moved to the gym. 10 to 2." }, 300);
    const picture = await as(carol).uploadImage(TEST_PNG, "image/png");
    const pictured = await storyAt(carol, { image: picture.url }, 200);
    const another = await as(carol).uploadImage(TEST_PNG, "image/png");
    const both = await storyAt(carol, { text: "Tables are up", image: another.url }, 100);

    const forBob = await people(bob);
    assert.deepEqual(forBob.map((entry) => entry.fid), [bob.fid, carol.fid], "yours first");
    assert.deepEqual((await people(alice)).map((entry) => entry.fid), [carol.fid, bob.fid], "then by newest story");
    assert.equal(forBob[1]!.username, "carol");
    const carols = forBob[1]!.stories;
    assert.deepEqual(carols.map((story) => story.hash), [pictured, both], "each person's oldest first");
    assert.equal(carols[0]!.story, true);
    assert.equal(carols[0]!.seen, false);
    assert.equal(carols[0]!.embeds[0]!.type, "image");
    assert.equal(carols[1]!.text, "Tables are up");
    assert.equal(carols[0]!.views, undefined, "only your own say how many watched");
    const own = forBob[0]!.stories[0]!;
    assert.deepEqual([own.hash, own.seen, own.views], [line, true, 0]);

    const hashes = [line, pictured, both];
    const feed = (await as(alice).feed(undefined, { replies: true })).posts;
    for (const hash of hashes) assert.ok(!findPost(feed, hash), "not in the feed");
    assert.ok(!(await as(alice).threads()).items.some((item) => hashes.includes(item.post.hash)), "not in threads");
    await rejects(as(alice).thread(line), 404);
  });

  test("the server holds a story's rules", async () => {
    const key = as(bob).membership.networkKey;
    const send = async (body: Uint8Array) => as(bob).submit(await signMessage(MessageType.castAdd, body, bob.fid, key));
    const post = await as(alice).post({ text: "A post to point at" });

    await rejects(send(storyBody("a".repeat(141))), 400, /140/);
    assert.ok(await send(storyBody("👍🏽".repeat(100) + "a".repeat(40))), "140 as a person counts them");
    await rejects(send(storyBody("two\nlines")), 400, /one line/);
    await rejects(send(storyBody("")), 400, /empty/);
    await rejects(send(storyBody("hi", (body) => {
      const fids = new Protobuf();
      fids.packed(alice.fid);
      body.bytes(2, fids.data);
    })), 400, /mention/);
    await rejects(send(storyBody("hi", (body) => body.bytes(3, castId(alice.fid, post)))), 400, /reply/);
    await rejects(send(storyBody("hi", (body) => body.bytes(6, urlEmbed("https://example.com/x")))), 400, /links/);
    await rejects(send(storyBody("hi", (body) => {
      const embed = new Protobuf();
      embed.bytes(2, castId(alice.fid, post));
      body.bytes(6, embed.data);
    })), 400, /quoted/);
    const one = await as(bob).uploadImage(TEST_PNG, "image/png");
    const two = await as(bob).uploadImage(TEST_PNG, "image/png");
    await rejects(send(storyBody("hi", (body) => {
      body.bytes(6, urlEmbed(one.url));
      body.bytes(6, urlEmbed(two.url));
    })), 400, /one picture/);
    const carols = await as(carol).uploadImage(TEST_PNG, "image/png");
    await rejects(send(storyBody("", (body) => body.bytes(6, urlEmbed(carols.url)))), 400, /isn't on this network/);
    await rejects(send(storyBody("hi", () => {}, "https://example.com/channel")), 400, /marks a story/);
    // Encoders like Farcaster's send the packed mention fields empty.
    assert.ok(await send(storyBody("Empty mentions are fine", (body) => {
      body.bytes(2, new Uint8Array());
      body.bytes(5, new Uint8Array());
    })));
  });

  test("a member can have 20 live stories", async () => {
    const live = (await people(erin)).find((entry) => entry.fid === erin.fid)?.stories.length ?? 0;
    for (let index = live; index < MAX_LIVE_STORIES; index++) await storyAt(erin, { text: `Story ${index}` }, 30);
    await rejects(storyAt(erin, { text: "One too many" }, 30), 400, /20 stories/);
    for (const story of (await people(erin))[0]!.stories) await as(erin).remove(story.hash);
    assert.deepEqual((await people(erin)).filter((entry) => entry.fid === erin.fid), [], "deleted like posts");
  });

  test("stories take likes, not replies in a thread, and likes reach activity only for an app that asks", async () => {
    const story = await storyAt(erin, { text: "Anyone have a ladder?" }, 50);
    await rejects(as(bob).reply({ fid: erin.fid, hash: story }, { text: "Me" }), 400, /likes, not replies/);

    await as(bob).like({ fid: erin.fid, hash: story });
    const asked = (await as(erin).activity(undefined, { likes: true })).items;
    assert.ok(!asked.some((item) => item.post.hash === story), "not without stories=1");
    const withStories = (await as(erin).activity(undefined, { likes: true, stories: true })).items;
    const item = withStories.find((entry) => entry.post.hash === story);
    assert.equal(item?.kind, "like");
    assert.equal(item?.post.story, true);
    const forBob = await storyOf(bob, story);
    assert.deepEqual([forBob?.liked, forBob?.likes], [true, 1]);
  });

  test("a reply to a story is a post of its own, marked with the story, and in its author's activity for an app that asks", async () => {
    const story = await storyAt(erin, { text: "Ferry home" }, 60);
    const reply = await as(bob).post({ text: "Best commute in the city", embeds: [{ post: { fid: erin.fid, hash: story } }] });

    const post = findPost((await as(alice).feed(undefined, { replies: true })).posts, reply)!;
    assert.ok(post, "in the feed, as a post");
    assert.deepEqual(post.storyReply, { fid: erin.fid, hash: story });
    assert.deepEqual([post.parent, post.parentFid, post.embeds], [null, null, []], "not a reply in a thread, and the story isn't an embed");
    assert.ok(post.message, "its signed message, which still names the story");
    assert.deepEqual((await as(alice).thread(reply)).post.storyReply, { fid: erin.fid, hash: story });

    const asked = (await as(erin).activity(undefined, { quotes: true, storyReplies: true })).items;
    const item = asked.find((entry) => entry.post.hash === reply);
    assert.equal(item?.kind, "storyReply");
    assert.deepEqual([item?.parent?.hash, item?.parent?.story], [story, true], "with the story while it's live");
    const older = (await as(erin).activity(undefined, { quotes: true, stories: true })).items;
    assert.ok(!older.some((entry) => entry.post.hash === reply), "not for an app that doesn't ask, nor as a quote");
    assert.ok(!(await as(bob).activity(undefined, { storyReplies: true })).items.some((entry) => entry.post.hash === reply), "not in its author's");
  });

  test("the server holds a story reply's rules", async () => {
    const story = await storyAt(erin, { text: "Tables are up" }, 70);
    const other = await storyAt(carol, { text: "Come by" }, 70);
    const post = await as(alice).post({ text: "A post to answer" });
    const quoting = (fid: number, hash: string) => ({ post: { fid, hash } });
    await rejects(as(erin).post({ text: "Me", embeds: [quoting(erin.fid, story)] }), 400, /your own story/);
    await rejects(as(bob).post({ text: "Both", embeds: [quoting(erin.fid, story), quoting(carol.fid, other)] }), 400, /one story/);
    await rejects(as(bob).reply({ fid: alice.fid, hash: post }, { text: "Both", embeds: [quoting(erin.fid, story)] }), 400, /answer a post too/);
    await rejects(as(bob).post({ text: "", embeds: [quoting(erin.fid, story)] }), 400, /empty/);
    await rejects(as(bob).post({ text: "Wrong author", embeds: [quoting(carol.fid, story)] }), 400, /isn't here/);
    const picture = await as(bob).uploadImage(TEST_PNG, "image/png");
    assert.ok(await as(bob).post({ text: "", embeds: [quoting(erin.fid, story), { url: picture.url }] }), "a picture alone answers it");
  });

  test("watching marks a story seen for its viewer, and only its author sees who watched", async () => {
    const story = await storyAt(alice, { text: "Seen by" }, 40);
    await as(bob).seen(story);
    await as(bob).seen(story);
    await as(carol).like({ fid: alice.fid, hash: story });
    await as(carol).seen(story);
    await as(alice).seen(story);

    assert.equal((await storyOf(bob, story))?.seen, true);
    assert.equal((await storyOf(erin, story))?.seen, false);
    const views = await as(alice).views(story);
    assert.equal(views.count, 2, "once each, and not its author");
    assert.deepEqual(views.viewers.map((viewer) => [viewer.username, viewer.liked]).sort(), [["bob", false], ["carol", true]]);
    await rejects(as(bob).views(story), 403);
    assert.equal((await storyOf(alice, story))?.views, 2);
    await rejects(as(bob).seen("0x" + "ab".repeat(20)), 404);
  });

  test("stories from someone you muted stay out", async () => {
    await storyAt(carol, { text: "Muted?" }, 20);
    await as(erin).mute(carol.fid);
    assert.ok(!(await people(erin)).some((entry) => entry.fid === carol.fid));
    await as(erin).unmute(carol.fid);
    assert.ok((await people(erin)).some((entry) => entry.fid === carol.fid));
  });

  test("an unchanged GET /stories answers 304, and watching one makes a new tag", async () => {
    const read = (tag?: string) =>
      fixture.network.fetch("/api/v1/stories", { headers: { authorization: `Bearer ${as(erin).membership.token}`, ...(tag ? { "if-none-match": tag } : {}) } });
    const first = await read();
    const tag = first.headers.get("etag")!;
    assert.equal((await read(tag)).status, 304);
    const unseen = (await allStories(erin)).find((story) => !story.seen)!;
    await as(erin).seen(unseen.hash);
    assert.equal((await read(tag)).status, 200);
  });

  test("removing a member takes their stories and their views", async () => {
    const story = await storyAt(alice, { text: "For erin" }, 10);
    await as(erin).seen(story);
    const theirs = await storyAt(erin, { text: "Bye" }, 10);
    await as(alice).removeMember(erin.fid);
    assert.equal(await storyOf(alice, theirs), undefined);
    assert.equal((await as(alice).views(story)).count, 0);
  });

  test("a story ends a day after its time: reads leave it out on the minute, and the hourly job deletes it", async () => {
    const soon = await storyAt(bob, { text: "Ends in a few seconds" }, 24 * 60 * 60 - 3);
    assert.ok(await storyOf(alice, soon));
    await new Promise((resolve) => setTimeout(resolve, 4000));
    assert.equal(await storyOf(alice, soon), undefined);
    await rejects(as(alice).seen(soon), 404);
    await rejects(as(alice).like({ fid: bob.fid, hash: soon }), 400, /ended/);
    await rejects(as(alice).post({ text: "Too late", embeds: [{ post: { fid: bob.fid, hash: soon } }] }), 400, /ended/);

    // Kept for as long as posts are, so only a story's own day takes it.
    await as(alice).updateSettings({ retention: "forever" });
    const picture = await as(carol).uploadImage(TEST_PNG, "image/png");
    const pictured = await storyAt(carol, { text: "Gone tomorrow", image: picture.url }, 0);
    const full = ((await storyOf(bob, pictured))!.embeds[0] as { full: string }).full;
    await as(bob).seen(pictured);
    await as(bob).like({ fid: carol.fid, hash: pictured });
    const answer = await as(bob).post({ text: "See you there", embeds: [{ post: { fid: carol.fid, hash: pictured } }] });
    await fixture.network.runHourly(now() + 24 * 60 * 60 + 60);
    for (const person of [alice, bob, carol]) assert.equal(await as(person).signIn(), "approved");
    assert.equal(await storyOf(bob, pictured), undefined);
    assert.equal((await fetch(full)).status, 404, "its picture goes too");
    assert.ok(!(await as(carol).activity(undefined, { likes: true, stories: true })).items.some((item) => item.post.hash === pictured), "and its likes");
    // A reply to it goes with it (since November 30, 2026), from the feed and its author's activity.
    assert.equal(findPost((await as(alice).feed()).posts, answer), undefined);
    assert.ok(!(await as(carol).activity(undefined, { storyReplies: true })).items.some((item) => item.post.hash === answer));
  });

  test("a reply to a story, and every reply under it, ends with the story and goes in the hourly job", async () => {
    // The test before ran the hourly job a day ahead, which ended everyone's sessions.
    for (const person of [alice, bob, carol]) assert.equal(await as(person).signIn(), "approved");
    const story = await storyAt(carol, { text: "Ferry home" }, 600);
    const ends = now() - 600 + 24 * 60 * 60;
    const answer = await as(bob).post({ text: "Best commute in the city", embeds: [{ post: { fid: carol.fid, hash: story } }] });
    const under = await as(alice).reply({ fid: bob.fid, hash: answer }, { text: "Agreed" });
    const deeper = await as(bob).reply({ fid: alice.fid, hash: under }, { text: "The 7:40 especially" });
    const plain = await as(alice).post({ text: "Not about a story" });

    const thread = await as(alice).thread(answer);
    assert.equal(thread.post.ends, ends, "the story's end, on the reply");
    assert.deepEqual(thread.replies.map((reply) => reply.ends), [ends, ends], "and on each reply under it");
    assert.equal(findPost((await as(carol).feed()).posts, plain)?.ends, undefined, "nothing else ends");

    // An hour before it ends, nothing goes.
    await fixture.network.runHourly(ends - 60 * 60);
    for (const person of [alice, bob, carol]) assert.equal(await as(person).signIn(), "approved");
    assert.ok(findPost((await as(carol).feed()).posts, answer));

    await fixture.network.runHourly(ends + 60);
    for (const person of [alice, bob, carol]) assert.equal(await as(person).signIn(), "approved");
    const feed = (await as(carol).feed(undefined, { replies: true })).posts;
    for (const hash of [answer, under, deeper]) assert.equal(findPost(feed, hash), undefined, "the whole conversation goes");
    assert.ok(findPost(feed, plain), "and nothing else");
    await rejects(as(carol).thread(answer), 404);
  });
});

describe("stories' tags", () => {
  test("a story leaves the feed's tag alone and a post leaves stories'; likes and views move stories'", async () => {
    const read = async (person: Person, path: string, tag?: string) => {
      const answer = await fixture.network.fetch(`/api/v1${path}`,
        { headers: { authorization: `Bearer ${as(person).membership.token}`, ...(tag ? { "if-none-match": tag } : {}) } });
      await answer.arrayBuffer();
      return { status: answer.status, tag: answer.headers.get("etag")! };
    };
    const tags = new Map<string, string>();
    const look = async (person: Person, path: string) => tags.set(`${person.fid}${path}`, (await read(person, path)).tag);
    const expect = async (person: Person, path: string, status: 200 | 304, why: string) => {
      const answer = await read(person, path, tags.get(`${person.fid}${path}`));
      assert.equal(answer.status, status, why);
      tags.set(`${person.fid}${path}`, answer.tag);
    };
    // An earlier test runs the hourly job a day ahead, which ends everyone's sessions.
    for (const person of [alice, bob, carol]) assert.equal(await as(person).signIn(), "approved");
    for (const person of [alice, bob]) for (const path of ["/feed?threads=1", "/stories"]) await look(person, path);

    const story = await as(carol).story({ text: "Tags" });
    await expect(alice, "/feed?threads=1", 304, "a story isn't in the feed");
    await expect(alice, "/stories", 200, "a new story");
    await as(carol).post({ text: "A post" });
    await expect(alice, "/stories", 304, "a post isn't in stories");
    await expect(alice, "/feed?threads=1", 200, "a new post");
    await as(bob).like({ fid: carol.fid, hash: story });
    await expect(alice, "/stories", 200, "a like on a story");
    await expect(alice, "/feed?threads=1", 304, "which the feed doesn't show");

    const alices = await as(alice).story({ text: "Seen by" });
    await expect(alice, "/stories", 200, "her own story");
    await expect(bob, "/stories", 200, "her story, for bob");
    await look(carol, "/stories");
    await as(bob).seen(alices);
    await expect(alice, "/stories", 200, "a view of her story");
    await expect(bob, "/stories", 200, "a story bob watched");
    await expect(carol, "/stories", 304, "someone else watching someone else's story");
  });
});
