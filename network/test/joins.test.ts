import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import type { FeedJoin } from "../src/protocol/api.ts";
import { makePost } from "../src/protocol/messages.ts";
import { alice, bob, carol, erin, frank, now, useCabin } from "./fixtures.ts";

/**
 * "sam joined" lines: who joined, beside each Activity page that asks (`joins=1`), against the real
 * Worker on a local D1. The feed had them until November 27, 2026, and now sends none. Cabin is new,
 * so `joins_after` is 0 and every join shows.
 */

const fixture = useCabin();
const { as, joined } = fixture;

const fids = (joins: FeedJoin[]) => joins.map((join) => join.fid);
const newestFirst = (joins: FeedJoin[]) => [...joins].sort((a, b) => b.time - a.time || b.fid - a.fid);
/** Who joined, as `who`'s Activity tells it. */
const joinsFor = async (who: typeof alice, cursor?: string) => (await as(who).activity(cursor, { joins: true })).joins ?? [];

describe("who joined", () => {
  test("alice sees everyone who joined after her, newest first, and not herself", async () => {
    const joins = await joinsFor(alice);
    assert.deepEqual(new Set(fids(joins)), new Set([bob.fid, carol.fid, erin.fid]));
    assert.deepEqual(joins, newestFirst(joins));
    assert.equal(joins.find((join) => join.fid === bob.fid)?.username, "bob");
    assert.equal(joins.find((join) => join.fid === erin.fid)?.username, "erin");
    assert.ok(joins.every((join) => join.avatar === null && join.time > now() - 600));
  });

  test("bob sees alice's join, and not his own", async () => {
    const joins = await joinsFor(bob);
    assert.ok(fids(joins).includes(alice.fid));
    assert.ok(!fids(joins).includes(bob.fid));
  });

  test("the feed has none any more, in either shape, and Activity has none unless asked", async () => {
    assert.deepEqual((await as(alice).threads()).joins, []);
    assert.deepEqual((await as(alice).feed(undefined, { replies: true })).joins, []);
    assert.equal((await as(alice).activity(undefined, { likes: true, quotes: true })).joins, undefined);
  });

  test("someone muted drops out of the muter's Activity, and someone removed out of everyone's", async () => {
    const code = await as(alice).createInvite({ uses: 1 });
    await joined(frank, code.code);
    await as(frank).signIn();
    assert.ok(fids(await joinsFor(alice)).includes(frank.fid));

    await as(alice).mute(frank.fid);
    assert.ok(!fids(await joinsFor(alice)).includes(frank.fid));
    assert.ok(fids(await joinsFor(bob)).includes(frank.fid), "bob didn't mute him");
    await as(alice).unmute(frank.fid);

    await as(alice).removeMember(frank.fid);
    assert.ok(!fids(await joinsFor(alice)).includes(frank.fid));
    assert.ok(!fids(await joinsFor(bob)).includes(frank.fid));
  });
});

describe("pages", () => {
  // 51 replies to alice, all older than the joins: her first Activity page's last item is older than
  // every join, so they all go on the first page, and none on the second.
  before(async () => {
    const start = now() - 60 * 60;
    const root = await makePost(alice.fid, { text: "hello" }, as(alice).membership.networkKey, new Date((start - 1) * 1000));
    await as(alice).submit(root);
    const parent = { fid: alice.fid, hash: (await as(alice).threads()).items[0]!.post.hash };
    for (let second = 0; second < 51; second++) {
      const message = await makePost(carol.fid, { text: `reply ${second}`, parent }, as(carol).membership.networkKey, new Date((start + second) * 1000));
      await as(carol).submit(message);
    }
  });

  test("each join is on one page", async () => {
    const first = await as(alice).activity(undefined, { joins: true });
    assert.ok(first.next, "two pages");
    assert.deepEqual(new Set(fids(first.joins ?? [])), new Set([bob.fid, carol.fid, erin.fid]));
    assert.deepEqual(await joinsFor(alice, first.next!), []);
  });
});
