import assert from "node:assert/strict";
import { test } from "node:test";
import { alice, bob, carol, rejects, useCabin } from "./fixtures.ts";

/**
 * DAILY_READS=off, for a network on Workers Paid: a member past the day's reads still reads, and changes
 * still count. Reads are counted all the same, and the admin's Usage page shows them. cost.test.ts has
 * the limit on. COST_HEADERS for the hook that spends a member's day, and for what a read cost.
 */

const fixture = useCabin({ COST_HEADERS: "1", DAILY_READS: "off" });
const { as } = fixture;

const spend = (kind: string) => fixture.network.fetch(`/__test/daily?fid=${bob.fid}&kind=${kind}&left=0`, { method: "POST" });

test("past the day's reads, a member still reads; past its changes, still refused", async () => {
  assert.equal((await spend("reads")).status, 204);
  assert.ok(Array.isArray((await as(bob).feed()).posts), "the feed still answers");
  assert.ok(await as(bob).post({ text: "Changes still count" }));
  assert.equal((await spend("writes")).status, 204);
  await rejects(as(bob).post({ text: "One too many" }), 429, /lot of changes/);
});

/** The admin's Usage page, signing in afresh, since the hourly job these tests run ahead of time ends sessions. */
async function usage() {
  await as(alice).signIn();
  const link = await as(alice).adminLink();
  const signedIn = await fixture.network.fetch(new URL(link).pathname + new URL(link).search, { redirect: "manual" });
  const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0]!;
  return (await fixture.network.fetch("/admin/usage", { headers: { cookie } })).text();
}

test("reads are still counted, and Usage shows who read the most", async () => {
  for (let index = 0; index < 40; index++) await as(carol).post({ text: `Post ${index}` });
  // A new cursor misses the cache, and a page of conversations takes more than FREE_READ rows, so it counts.
  const cursor = Buffer.from(`${Math.floor(Date.now() / 1000) + 3600}:0x${"f".repeat(40)}`).toString("base64url");
  const read = await fixture.network.fetch(`/api/v1/feed?threads=1&cursor=${cursor}`, { headers: { authorization: `Bearer ${as(carol).membership.token}` } });
  assert.equal(read.status, 200);
  const html = await usage();
  assert.match(html, /This network has no daily limit on reads\./);
  const rowOf = (name: string) => new RegExp(`<div class="row"><div class="grow"><strong>@${name}</strong>.*?</div></div>`, "s").exec(html)?.[0] ?? "";
  // bob's day, which the first test spent: today, in 7 days, and in 30.
  assert.equal(rowOf("bob").split('<div class="num">1,000,000').length - 1, 3, rowOf("bob"));
  const carols = [...rowOf("carol").matchAll(/<div class="num">([\d,]+)<span class="meta">1 read<\/span>/g)].map((match) => Number(match[1]!.replaceAll(",", "")));
  assert.equal(carols.length, 3, rowOf("carol"));
  assert.ok(carols.every((rows) => rows > 100 && rows === carols[0]), `carol's one read, of ${carols[0]} rows`);
  assert.ok(html.indexOf("@bob") < html.indexOf("@carol"), "most rows first");
});

test("reads are kept 30 days, and other counts one", async () => {
  const hourly = (days: number) => fixture.network.fetch(`/__test/hourly?at=${Math.floor(Date.now() / 1000) + days * 86400}`, { method: "POST" });
  assert.equal((await hourly(2)).status, 204);
  assert.match(await usage(), /@bob/, "two days on, the reads are still there");
  await as(bob).signIn();
  assert.ok(await as(bob).post({ text: "A new day of changes" }), "and the day's changes are forgotten");
  assert.equal((await hourly(32)).status, 204);
  assert.match(await usage(), /Nothing counted yet\./);
});
