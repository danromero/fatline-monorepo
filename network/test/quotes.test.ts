import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { TEST_PNG } from "../client/local.ts";
import type { Person } from "../client/local.ts";
import type { ActivityItem, Post, PostEmbed } from "../src/protocol/api.ts";
import { makePost } from "../src/protocol/messages.ts";
import type { Draft } from "../src/protocol/messages.ts";
import { MIGRATIONS } from "../src/server/migrations.ts";
import { bob, carol, erin, findPost, now, useCabin } from "./fixtures.ts";

/**
 * Quote posts: a quoted post comes with its pictures, a link to a post here comes with that post, and
 * with `quotes=1` activity has the posts quoting yours. Against the real Worker on a local D1.
 */

const fixture = useCabin();
const { as } = fixture;

// Signed a second apart, so each test's items come in a known order without waiting.
const start = now() - 20 * 60 * 60;
const at = (second: number) => new Date((start + second) * 1000);
const post = (person: Person, draft: Draft, second: number) =>
  makePost(person.fid, draft, as(person).membership.networkKey, at(second)).then((message) => as(person).submit(message));

const postLink = (hash: string, host = fixture.network.host) => `https://${host}/p/${hash}`;
const feedPost = async (hash: string): Promise<Post> => findPost((await as(carol).feed(undefined, { replies: true })).posts, hash)!;
const quotes = (person: Person) => as(person).activity(undefined, { quotes: true });
/** Each item as [kind, post, parent]. */
const summary = (items: ActivityItem[]) => items.map((item) => [item.kind, item.post.hash, item.parent?.hash ?? null]);

describe("quote posts", () => {
  let ferry: string;
  let quote: string;
  let linked: string;
  let shouty: string;

  test("a quoted post comes with its pictures, and none of its other embeds", async () => {
    const picture = await as(bob).uploadImage(TEST_PNG, "image/png");
    ferry = await post(bob, { text: "Took the ferry", embeds: [{ url: picture.url }, { url: "https://example.com/ferry" }] }, 0);
    quote = await post(carol, { text: "Doing this tomorrow", embeds: [{ post: { fid: bob.fid, hash: ferry } }] }, 1);
    const [embed] = (await feedPost(quote)).embeds;
    assert.ok(embed?.type === "post" && embed.post);
    assert.equal(embed.post.hash, ferry);
    assert.deepEqual(embed.post.embeds.map((item) => item.type), ["image"]);
    const [image] = embed.post.embeds;
    assert.ok(image?.type === "image" && image.src.includes("/display") && image.url === picture.url);
  });

  test("a link to a post here comes with that post and no preview; other links stay links", async () => {
    const upper = `https://${fixture.network.host.toUpperCase()}/p/${ferry.toUpperCase().replace("0X", "0x")}`;
    linked = await post(erin, { text: "Same", embeds: [{ url: postLink(ferry) }] }, 2);
    shouty = await post(erin, { text: "Louder", embeds: [{ url: upper }] }, 3);
    const elsewhere = await post(erin, { text: "Elsewhere", embeds: [{ url: postLink(ferry, "other.example") }, { url: `${postLink(ferry)}/more` }] }, 4);

    const [link] = (await feedPost(linked)).embeds as PostEmbed[];
    assert.ok(link?.type === "link");
    assert.deepEqual(Object.keys(link), ["type", "url", "post"], "no preview");
    assert.equal(link.url, postLink(ferry));
    assert.equal(link.post?.hash, ferry);
    assert.deepEqual(link.post?.embeds.map((item) => item.type), ["image"]);

    const [loud] = (await feedPost(shouty)).embeds;
    assert.ok(loud?.type === "link" && loud.post?.hash === ferry, "the host and hash in any case, as the apps read them");

    const others = (await feedPost(elsewhere)).embeds;
    assert.deepEqual(others.map((item) => item.type === "link" && "post" in item), [false, false]);
    assert.deepEqual(others.map((item) => item.type === "link" && item.preview), [null, null]);
  });

  test("activity has the posts quoting yours with quotes=1, each with your post, and not without", async () => {
    assert.deepEqual(summary((await quotes(bob)).items), [
      ["quote", shouty, ferry], ["quote", linked, ferry], ["quote", quote, ferry],
    ], "a link to the post counts as a quote, in any case; the links elsewhere don't");
    const page = await quotes(bob);
    assert.deepEqual(Object.keys(page.items[0]!), ["kind", "post", "parent"]);
    assert.deepEqual(page.items[0]!.parent!.embeds.map((item) => item.type), ["image"], "your post, with its pictures");
    assert.deepEqual((await as(bob).activity()).items, [], "an app that doesn't ask sees none");
  });
});

describe("quotes in activity", () => {
  let mine: string;

  test("quoting yourself, or someone you muted, doesn't show", async () => {
    mine = await post(carol, { text: "Garden's in" }, 100);
    await post(carol, { text: "Still in", embeds: [{ post: { fid: carol.fid, hash: mine } }] }, 101);
    const muted = await post(erin, { text: "Nice", embeds: [{ url: postLink(mine) }] }, 102);
    const kind = await post(bob, { text: "Lovely", embeds: [{ post: { fid: carol.fid, hash: mine } }] }, 103);
    assert.deepEqual(summary((await quotes(carol)).items).filter(([, , parent]) => parent === mine), [
      ["quote", kind, mine], ["quote", muted, mine],
    ]);
    await as(carol).mute(erin.fid);
    assert.deepEqual(summary((await quotes(carol)).items).filter(([, , parent]) => parent === mine), [["quote", kind, mine]]);
    await as(carol).unmute(erin.fid);
  });

  test("a reply that quotes the post it answers shows once, as a reply", async () => {
    const reply = await post(bob, { text: "This", parent: { fid: carol.fid, hash: mine }, embeds: [{ post: { fid: carol.fid, hash: mine } }] }, 104);
    const items = summary((await quotes(carol)).items).filter(([, hash]) => hash === reply);
    assert.deepEqual(items, [["reply", reply, mine]]);
  });

  test("a quote goes with the post quoting, and with the post quoted", async () => {
    const other = await post(carol, { text: "Second" }, 200);
    const gone = await post(erin, { text: "Taking this back", embeds: [{ post: { fid: carol.fid, hash: other } }] }, 201);
    const stays = await post(bob, { text: "Keeping this", embeds: [{ url: postLink(other) }] }, 202);
    const about = async () => summary((await quotes(carol)).items).filter(([, , parent]) => parent === other);
    assert.deepEqual(await about(), [["quote", stays, other], ["quote", gone, other]]);

    await as(erin).remove(gone);
    assert.deepEqual(await about(), [["quote", stays, other]]);

    await as(carol).remove(other);
    assert.deepEqual(await about(), []);
    const [link] = (await feedPost(stays)).embeds;
    assert.ok(link?.type === "link");
    assert.deepEqual([link.url, link.post], [postLink(other), null], "the link says its post is gone");
  });

  test("a link to a post that isn't here makes no quote", async () => {
    const before = (await quotes(carol)).items.length;
    await post(bob, { text: "Nothing", embeds: [{ url: postLink(`0x${"ab".repeat(20)}`) }] }, 300);
    assert.equal((await quotes(carol)).items.length, before);
  });
});

describe("the migration that added quotes", () => {
  test("fills them from quotes and post links already here, without self quotes, deleted posts, or other paths", () => {
    const db = new DatabaseSync(":memory:");
    const added = MIGRATIONS.findIndex((migration) => migration.some((sql) => sql.includes("CREATE TABLE quotes")));
    assert.ok(added > 0);
    for (const sql of MIGRATIONS.slice(0, added).flat()) db.exec(sql);
    const hash = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
    const insert = db.prepare("INSERT INTO posts (hash, fid, time, parent, text, mentions, embeds, received, deleted) VALUES (?, ?, ?, NULL, '', '[]', ?, 1000, ?)");
    const row = (n: number, fid: number, embeds: unknown[], deleted: number | null = null) => insert.run(hash(n), fid, 1000 + n, JSON.stringify(embeds), deleted);
    row(1, 7, []);
    row(2, 7, [], 5); // a placeholder
    row(10, 8, [{ kind: "post", fid: 7, hash: hash(1) }]);
    row(11, 8, [{ kind: "link", url: `https://n.example/p/${hash(1)}` }]);
    row(12, 8, [{ kind: "link", url: `HTTPS://N.EXAMPLE/p/${hash(1).toUpperCase().replace("0X", "0x")}` }]);
    row(13, 7, [{ kind: "post", fid: 7, hash: hash(1) }]); // quoting yourself
    row(14, 8, [{ kind: "post", fid: 7, hash: hash(2) }]); // the quoted post is gone
    row(15, 8, [{ kind: "link", url: `https://n.example/p/${hash(1)}/more` }, { kind: "link", url: `https://n.example/x/p/${hash(1)}` }]);
    row(16, 8, [{ kind: "post", fid: 7, hash: hash(1) }], 6); // the quoting post is gone
    row(17, 8, [{ kind: "link", url: `https://n.example/p/${hash(99)}` }]); // names nothing here
    for (const sql of MIGRATIONS.slice(added).flat()) db.exec(sql);
    const quotes = db.prepare("SELECT post, quoted, quoted_fid, author, time FROM quotes ORDER BY post").all();
    assert.deepEqual(quotes.map((quote) => ({ ...quote })), [10, 11, 12].map((n) => ({ post: hash(n), quoted: hash(1), quoted_fid: 7, author: 8, time: 1000 + n })));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM posts").get()!.n, 10, "the posts stay as they were");
  });
});
