import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { InboxItem } from "../src/protocol/api.ts";
import { alice, bob, carol, rejects, useCabin } from "./fixtures.ts";

/** Errors from the apps, the admin pages' Errors tab, and errors and feedback in the admin's Activity. Against the real Worker on a local D1. */

const fixture = useCabin();
const { as } = fixture;

const inboxOf = async (person = alice) => (await as(person).activity(undefined, { inbox: true })).inbox;

describe("errors from the apps", () => {
  let cookie = "";
  let csrf = "";

  async function signIn(next?: string) {
    const link = new URL(await as(alice).adminLink());
    if (next !== undefined) link.searchParams.set("next", next);
    const response = await fixture.network.fetch(link.pathname + link.search, { redirect: "manual" });
    cookie = (response.headers.get("set-cookie") ?? "").split(";")[0]!;
    return response.headers.get("location");
  }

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

  const read = (path: string, token: string, tag?: string) =>
    fixture.network.fetch(`/api/v1${path}`, { headers: { authorization: `Bearer ${token}`, ...(tag ? { "if-none-match": tag } : {}) } });

  test("a member's error lands in the admin's Activity, tidied to one line, with its request, status, and build", async () => {
    assert.deepEqual(await inboxOf(), []);
    await as(bob).reportError({ message: "The network answered 500.\nTry again.", request: "POST /messages", status: 500 },
      { "fatline-app": "iphone/0.5" });
    await as(carol).reportError({ message: "x".repeat(400) });
    const [long, first] = (await inboxOf())!;
    assert.deepEqual({ ...first, id: undefined, time: undefined }, {
      kind: "error", id: undefined, time: undefined, fid: bob.fid, username: "bob",
      text: "The network answered 500. Try again.", detail: "POST /messages · 500 · iphone/0.5",
    } satisfies Partial<Record<keyof InboxItem, unknown>>);
    assert.equal(long!.username, "carol");
    assert.equal([...long!.text].length, 300);
    assert.ok(long!.text.endsWith("…"));
    assert.equal(long!.detail, undefined, "nothing but the words");
  });

  test("only the admin gets the inbox, and only on the first page; a bad error is a 400", async () => {
    assert.equal(await inboxOf(bob), undefined);
    assert.equal((await as(alice).activity(undefined, {})).inbox, undefined, "not without asking");
    await rejects(as(bob).reportError({ message: "  " }), 400);
    await rejects(as(bob).reportError({ message: "Bad", status: 1234 }), 400);
  });

  test("the admin's tag moves with a new error, and members' tags don't", async () => {
    const admin = as(alice).membership.token!;
    const member = as(bob).membership.token!;
    const adminTag = (await read("/activity?inbox=1", admin)).headers.get("etag")!;
    const memberTag = (await read("/activity", member)).headers.get("etag")!;
    assert.equal((await read("/activity?inbox=1", admin, adminTag)).status, 304);
    await as(carol).reportError({ message: "Couldn’t read the feed.", request: "GET /feed", status: 0 });
    assert.equal((await read("/activity?inbox=1", admin, adminTag)).status, 200);
    assert.equal((await read("/activity", member, memberTag)).status, 304);
  });

  test("feedback copies are in the inbox too, newest first", async () => {
    await as(alice).updateSettings({ feedback: true });
    const hash = await as(bob).post({ text: "@feedback The composer forgets my draft" });
    const [newest] = (await inboxOf())!;
    assert.deepEqual(newest, { kind: "feedback", id: hash, time: newest!.time, fid: bob.fid, username: "bob", text: "@feedback The composer forgets my draft" });
  });

  test("a sign-in link lands on the page it names, and anything else on Members", async () => {
    assert.equal(await signIn("errors"), "/admin/errors");
    assert.equal(await signIn("feedback"), "/admin/feedback?show=all");
    assert.equal(await signIn("https://example.com"), "/admin/members");
    assert.equal(await signIn(), "/admin/members");
  });

  test("the Errors tab lists them, copies them, and Delete all takes what it listed and nothing newer", async () => {
    const html = await page("/admin/errors");
    assert.match(html, /<a href="\/admin\/errors" class="here"[^>]*>Errors<span class="count">3<\/span>/);
    const ids = [...html.matchAll(/<article class="error" id="e(\d+)">/g)].map((match) => Number(match[1]));
    assert.equal(ids.length, 3);
    assert.deepEqual(ids, [...ids].sort((a, b) => b - a), "newest first");
    assert.match(html, /The network answered 500\. Try again\./);
    assert.match(html, /POST \/messages · 500 · iphone\/0\.5/);
    assert.match(html, /# Errors from Cabin \(3\)/);
    // In the HTML's textarea, quotes are &quot;.
    assert.match(html, /UTC · @bob · &quot;POST \/messages&quot; · 500 · iphone\/0\.5: &quot;The network answered 500\. Try again\.&quot;/);

    const oldest = /name="oldest" value="(\d+)"/.exec(html)![1]!;
    const newest = /name="newest" value="(\d+)"/.exec(html)![1]!;
    await as(bob).reportError({ message: "After the page was read" });
    assert.equal(await submit("/admin/errors/delete-all", { oldest, newest }), "/admin/errors?message=errors-cleared");
    const after = await page("/admin/errors");
    assert.equal([...after.matchAll(/<article class="error"/g)].length, 1);
    assert.match(after, /After the page was read/);
    assert.match(await page("/admin/log"), /deleted 3 errors/);
    assert.deepEqual((await inboxOf())!.filter((item) => item.kind === "error").map((item) => item.text), ["After the page was read"]);
  });

  test("Feedback's Delete all takes the copies it listed", async () => {
    const html = await page("/admin/feedback");
    assert.match(html, /<article class="feedback" id="f0x[0-9a-f]{40}">/);
    const posts = /name="posts" value="([^"]+)"/.exec(html)![1]!;
    assert.equal(posts.split(",").length, 1);
    assert.equal(await submit("/admin/feedback/delete-all", { posts, show: "new" }), "/admin/feedback?message=feedback-cleared");
    assert.match(await page("/admin/feedback"), /Nothing new\./);
    assert.deepEqual((await inboxOf())!.filter((item) => item.kind === "feedback"), []);
  });
});
