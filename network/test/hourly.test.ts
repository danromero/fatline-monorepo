import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { TEST_PNG } from "../client/local.ts";
import { alice, bob, findPost, now, useCabin } from "./fixtures.ts";

/** The hourly job's retention. Against the real Worker on a local D1, with a network of this file's own. */

const fixture = useCabin();
const { as } = fixture;

describe("the hourly job", () => {
  test("with retention at 30 days, posts go 30 days after their time, and not before", async () => {
    for (const person of [alice, bob]) assert.equal(await as(person).signIn(), "approved");
    const keep = await as(bob).post({ text: "Kept forever" });
    await fixture.network.runHourly(now() + 31 * 24 * 60 * 60);
    for (const person of [alice, bob]) assert.equal(await as(person).signIn(), "approved");
    assert.ok(findPost((await as(bob).feed()).posts, keep), "retention is forever by default");

    await as(alice).updateSettings({ retention: "30 days" });
    const soon = await as(bob).post({ text: "Gone in 30 days" });
    const picture = await as(bob).uploadImage(TEST_PNG, "image/png");
    const pictured = await as(bob).post({ text: "My picture goes too", embeds: [{ url: picture.url }] });
    const full = (findPost((await as(bob).feed()).posts, pictured)!.embeds[0] as { full: string }).full;
    await fixture.network.runHourly(now() + 29 * 24 * 60 * 60);
    for (const person of [alice, bob]) assert.equal(await as(person).signIn(), "approved");
    assert.ok(findPost((await as(bob).feed()).posts, soon), "still here after 29 days");

    await fixture.network.runHourly(now() + 31 * 24 * 60 * 60);
    for (const person of [alice, bob]) assert.equal(await as(person).signIn(), "approved");
    const after = (await as(bob).feed()).posts;
    assert.ok(!findPost(after, soon), "gone after 31 days");
    assert.equal((await fetch(full)).status, 404, "and the pictures expired posts used");
    assert.ok(!findPost(after, keep), "and so is everything else that old");
  });

  test("with retention at 14 days, posts go 14 days after their time, and not before", async () => {
    for (const person of [alice, bob]) assert.equal(await as(person).signIn(), "approved");
    await as(alice).updateSettings({ retention: "14 days" });
    assert.equal((await as(alice).settings()).retention, "14 days");
    const soon = await as(bob).post({ text: "Gone in 14 days" });
    await fixture.network.runHourly(now() + 13 * 24 * 60 * 60);
    for (const person of [alice, bob]) assert.equal(await as(person).signIn(), "approved");
    assert.ok(findPost((await as(bob).feed()).posts, soon), "still here after 13 days");

    await fixture.network.runHourly(now() + 15 * 24 * 60 * 60);
    for (const person of [alice, bob]) assert.equal(await as(person).signIn(), "approved");
    assert.ok(!findPost((await as(bob).feed()).posts, soon), "gone after 15 days");
  });
});
