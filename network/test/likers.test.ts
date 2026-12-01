import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Person } from "../client/local.ts";
import { makeLike, makePost, makeRemoval, makeStory } from "../src/protocol/messages.ts";
import type { Draft, PostRef } from "../src/protocol/messages.ts";
import { base64url } from "../src/server/http.ts";
import { alice, bob, carol, erin, now, rejects, useCabin } from "./fixtures.ts";

/** GET /posts/{hash}/likes, Liked by: who liked a post, newest first. Against the real Worker on a local D1. */

const fixture = useCabin({ STORIES: "on" });
const { as } = fixture;

const start = now() - 20 * 60 * 60;
const at = (second: number) => new Date((start + second) * 1000);
const post = (person: Person, draft: Draft, second: number) =>
  makePost(person.fid, draft, as(person).membership.networkKey, at(second)).then((message) => as(person).submit(message));
const like = (person: Person, target: PostRef, second: number) =>
  makeLike(person.fid, target, as(person).membership.networkKey, at(second)).then((message) => as(person).submit(message));
const names = (page: { likers: { username: string }[] }) => page.likers.map((liker) => liker.username);

describe("Liked by", () => {
  let liked: string;

  test("names everyone who liked a post, newest first, for any member", async () => {
    liked = await post(bob, { text: "Liked by four" }, 0);
    await like(alice, { fid: bob.fid, hash: liked }, 1);
    await like(carol, { fid: bob.fid, hash: liked }, 2);
    await like(erin, { fid: bob.fid, hash: liked }, 3);
    await like(bob, { fid: bob.fid, hash: liked }, 4);
    const page = await as(alice).likers(liked);
    assert.deepEqual(names(page), ["bob", "erin", "carol", "alice"], "the author's own like counts, as in the count");
    assert.equal(page.next, null);
    assert.equal(page.likers[3]!.time, start + 1);
  });

  test("leaves out people the viewer muted, only for that viewer", async () => {
    await as(carol).mute(alice.fid);
    assert.deepEqual(names(await as(carol).likers(liked)), ["bob", "erin", "carol"]);
    assert.deepEqual(names(await as(erin).likers(liked)), ["bob", "erin", "carol", "alice"]);
    await as(carol).unmute(alice.fid);
  });

  test("a cursor starts after the like it names", async () => {
    const cursor = base64url(new TextEncoder().encode(`${start + 2}:${carol.fid}`));
    assert.deepEqual(names(await as(alice).likers(liked, cursor)), ["alice"]);
    await rejects(as(alice).likers(liked, "not-a-cursor"), 400);
  });

  test("a limit names that many, with a cursor to the rest", async () => {
    const first = await as(alice).likers(liked, undefined, 3);
    assert.deepEqual(names(first), ["bob", "erin", "carol"]);
    assert.deepEqual(names(await as(alice).likers(liked, first.next!, 3)), ["alice"]);
    await rejects(as(alice).likers(liked, undefined, 0), 400);
    await rejects(as(alice).likers(liked, undefined, 101), 400);
  });

  test("an unliked post has none; a story, a deleted post, or no post isn't there", async () => {
    const quiet = await post(carol, { text: "Nobody yet" }, 10);
    assert.deepEqual(await as(bob).likers(quiet), { likers: [], next: null });
    const story = await as(bob).submit(await makeStory(bob.fid, { text: "Today" }, as(bob).membership.networkKey));
    await rejects(as(alice).likers(story), 404);
    await as(carol).submit(await makeRemoval(carol.fid, quiet, as(carol).membership.networkKey));
    await rejects(as(alice).likers(quiet), 404);
    await rejects(as(alice).likers(`0x${"0".repeat(40)}`), 404);
  });
});
