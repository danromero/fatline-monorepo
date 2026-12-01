import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { alice, bob, rejects, useCabin } from "./fixtures.ts";

/** Screenshots: what the admin lets a screenshot of the network show in its apps. Against the real Worker on a local D1, with a network of this file's own. */

const fixture = useCabin();
const { as } = fixture;

describe("screenshots", () => {
  let cookie = "";
  let csrf = "";

  async function page(path: string) {
    const response = await fixture.network.fetch(path, { headers: { cookie }, redirect: "manual" });
    const html = await response.text();
    csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? csrf;
    return html;
  }

  async function submit(path: string, fields: Record<string, string>) {
    const response = await fixture.network.fetch(path, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded", origin: `http://${fixture.network.host}` },
      body: new URLSearchParams({ csrf, ...fields }).toString(),
    });
    return response.headers.get("location") ?? "";
  }

  test("allowed until the admin chooses", async () => {
    assert.equal((await as(bob).network()).screenshots, "allowed");
    assert.equal((await as(alice).settings()).screenshots, "allowed");
  });

  test("the admin's choice reaches members, and only the three choices are taken", async () => {
    assert.equal((await as(alice).updateSettings({ screenshots: "names" })).screenshots, "names");
    assert.equal((await as(bob).network()).screenshots, "names");
    await rejects(as(alice).updateSettings({ screenshots: "blur" as never }), 400, /screenshots should be "allowed" or "names" or "posts"/);
    await rejects(as(bob).updateSettings({ screenshots: "allowed" }), 403);
    assert.equal((await as(bob).network()).screenshots, "names");
  });

  test("Settings on the admin pages offers it and saves it", async () => {
    const link = new URL(await as(alice).adminLink());
    const response = await fixture.network.fetch(link.pathname + link.search, { redirect: "manual" });
    cookie = (response.headers.get("set-cookie") ?? "").split(";")[0]!;
    const before = await page("/admin/settings");
    assert.match(before, /<input type="radio" name="screenshots" value="names" checked> Hide names and profile pictures/);
    assert.match(before, /Nothing stops a photo of the screen\./);

    // A form without the field, as from a page from before it, leaves it as it was.
    assert.equal(await submit("/admin/settings", { name: "The Cabin", retention: "forever" }), "/admin/settings?message=saved");
    assert.equal((await as(bob).network()).screenshots, "names");

    assert.equal(await submit("/admin/settings", { name: "The Cabin", retention: "forever", screenshots: "posts" }), "/admin/settings?message=saved");
    assert.equal((await as(bob).network()).screenshots, "posts");
    assert.match(await page("/admin/settings"), /value="posts" checked> Hide posts: a screenshot shows a card in place of the feed/);
  });
});
