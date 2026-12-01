import assert from "node:assert/strict";
import { connect } from "node:net";
import { before, describe, test } from "node:test";
import { NetworkClient } from "../client/client.ts";
import { newPerson, TEST_PNG } from "../client/local.ts";
import { gif } from "./handmade.ts";
import { alice, bob, now, rejects, useCabin } from "./fixtures.ts";

/** The admin pages: sign-in links, cookies, forms, and settings. Against the real Worker on a local D1, with a network of this file's own. */

const fixture = useCabin();
const { as, joined, devices } = fixture;

describe("admin pages", () => {
  let cookie = "";
  let csrf = "";

  async function page(path: string) {
    const response = await fixture.network.fetch(path, { headers: { cookie }, redirect: "manual" });
    const html = await response.text();
    csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? csrf;
    return { status: response.status, html };
  }

  async function submit(path: string, fields: Record<string, string>, headers: Record<string, string> = {}) {
    return fixture.network.fetch(path, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded", origin: `http://${fixture.network.host}`, ...headers },
      body: new URLSearchParams(fields).toString(),
    });
  }

  /** The body as a browser would encode it, sent in pieces, which goes without a Content-Length. */
  async function submitInPieces(path: string, fields: URLSearchParams | FormData) {
    const { type, bytes } = await encode(fields);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += 16 * 1024) controller.enqueue(bytes.slice(at, at + 16 * 1024));
        controller.close();
      },
    });
    return fixture.network.fetch(path, { method: "POST", redirect: "manual", headers: { cookie, "content-type": type, origin: `http://${fixture.network.host}` }, body, duplex: "half" });
  }

  /** Sends the body chunked, with a Content-Length of 10 as well, over a socket of its own because fetch won't lie. Answers the status. */
  async function submitWithFalseLength(path: string, fields: URLSearchParams | FormData) {
    const { type, bytes } = await encode(fields);
    const head = [`POST ${path} HTTP/1.1`, `host: ${fixture.network.host}`, `cookie: ${cookie}`, `origin: http://${fixture.network.host}`, `content-type: ${type}`,
      "content-length: 10", "transfer-encoding: chunked", "connection: close", "", ""].join("\r\n");
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = connect(Number(new URL(`http://${fixture.network.host}`).port), "127.0.0.1", () => {
        socket.write(head);
        socket.write(`${bytes.length.toString(16)}\r\n`);
        socket.write(bytes);
        socket.end("\r\n0\r\n\r\n");
      });
      let text = "";
      socket.on("data", (data: Buffer) => (text += data.toString("latin1")));
      socket.on("end", () => resolve(text));
      // The server can close as soon as it has answered, before the rest of the body is written.
      socket.on("error", (error: NodeJS.ErrnoException) => (error.code === "EPIPE" || error.code === "ECONNRESET" ? resolve(text) : reject(error)));
    });
    return Number(/^HTTP\/1\.1 (\d{3})/.exec(answer)?.[1]);
  }

  async function encode(fields: URLSearchParams | FormData) {
    const encoded = new Request("http://localhost/", { method: "POST", body: fields });
    return { type: encoded.headers.get("content-type")!, bytes: new Uint8Array(await encoded.arrayBuffer()) };
  }

  test("only the admin gets a sign-in link, and it works once", async () => {
    await rejects(as(bob).adminLink(), 403);
    const link = await as(alice).adminLink();
    assert.ok(link.startsWith(`http://${fixture.network.host}/admin/login?token=`));
    const path = new URL(link).pathname + new URL(link).search;
    const first = await fixture.network.fetch(path, { redirect: "manual" });
    assert.equal(first.status, 303);
    assert.equal(first.headers.get("location"), "/admin/members");
    const setCookie = first.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    cookie = setCookie.split(";")[0]!;
    assert.equal((await fixture.network.fetch(path, { redirect: "manual" })).status, 401);
  });

  test("the pages need the cookie", async () => {
    assert.equal((await fixture.network.fetch("/admin/members")).status, 401);
    const { status, html } = await page("/admin/members");
    assert.equal(status, 200);
    assert.match(html, /4 members/);
    assert.doesNotMatch(html, /Requests/, "join requests went with Farcaster");
    assert.ok(csrf.length > 10);
    for (const path of ["/admin/invites", "/admin/reports", "/admin/usage", "/admin/settings", "/admin/log"]) {
      assert.equal((await page(path)).status, 200, path);
    }
    // A console's old link to Requests lands on Members.
    const requests = await fixture.network.fetch("/admin/requests", { headers: { cookie }, redirect: "manual" });
    assert.deepEqual([requests.status, requests.headers.get("location")], [303, "/admin/members"]);
  });

  test("forms need their token, and can't come from another site", async () => {
    // With no-referrer, browsers send Origin: null on form posts and every form would be refused.
    const response = await fixture.network.fetch("/admin/members", { headers: { cookie } });
    assert.equal(response.headers.get("referrer-policy"), "same-origin");
    assert.equal((await submit("/admin/invites", { uses: "1", expires: "never" })).status, 403);
    assert.equal((await submit("/admin/invites", { csrf, uses: "1", expires: "never" }, { origin: "https://evil.example" })).status, 403);
  });

  test("making a code, and changing settings", async () => {
    const made = await submit("/admin/invites", { csrf, uses: "unlimited", expires: "7" });
    assert.equal(made.status, 303);
    assert.equal(made.headers.get("location"), "/admin/invites?message=made");
    assert.match((await page("/admin/invites?message=made")).html, /<p class="notice" role="status">Made a code\./);
    const invites = (await page("/admin/invites")).html;
    assert.match(invites, /Anyone with it|Unlimited uses/);
    assert.doesNotMatch(invites, /Invite page/, "the secret invite page went with requests");

    assert.equal((await submit("/admin/settings", { csrf, name: "The Cabin", retention: "forever" })).status, 303);
    assert.equal((await as(alice).settings()).name, "The Cabin");
    const refused = await submit("/admin/settings", { csrf, name: "x".repeat(65), retention: "forever" });
    assert.equal(refused.headers.get("location"), "/admin/settings?error=name-too-long");
    assert.match((await page("/admin/settings?error=name-too-long")).html, /role="alert">A name is at most 64 characters\./);
  });

  test("Sign out everywhere, from the members page", async () => {
    const jude = newPerson("jude");
    const code = await as(alice).createInvite();
    assert.equal(await joined(jude, code.code), "approved");
    assert.equal(await as(jude).signIn(), "approved");
    const members = (await page("/admin/members")).html;
    assert.ok(members.includes(`action="/admin/members/${jude.fid}/sign-out"`), "a button for a member");
    assert.ok(!members.includes(`action="/admin/members/${alice.fid}/sign-out"`), "and none for the admin, who needs a welcome-back link in hand");

    const done = await submit(`/admin/members/${jude.fid}/sign-out`, { csrf });
    assert.equal(done.status, 303);
    assert.equal(done.headers.get("location"), "/admin/members?message=signed-out");
    assert.match((await page("/admin/members?message=signed-out")).html, /Signed out everywhere\./);
    await rejects(as(jude).feed(), 401);
    assert.equal(await as(jude).signIn(), "refused");
    assert.ok((await as(alice).members()).some((member) => member.fid === jude.fid));
  });

  test("notices come from fixed codes, so a link can't put its own words on a page", async () => {
    const made = "/admin/members?message=Your+session+expired.+Sign+in+at+evil.example&error=Call+555-0100";
    const { status, html } = await page(made);
    assert.equal(status, 200);
    assert.ok(!html.includes("evil.example") && !html.includes("555-0100"), "the link's words aren't shown");
    assert.ok(!html.includes('class="notice'), "and nothing shows in their place");
    for (const code of ["constructor", "__proto__", "toString"]) {
      assert.ok(!(await page(`/admin/members?message=${code}&error=${code}`)).html.includes('class="notice'), code);
    }
    const failed = await submit("/admin/members/9999/remove", { csrf });
    assert.equal(failed.headers.get("location"), "/admin/members?error=no-member");
  });

  test("Settings has nothing of Farcaster's: no joining by follows, no hub, no leaving", async () => {
    const settingsPage = (await page("/admin/settings")).html;
    assert.doesNotMatch(settingsPage, /Farcaster|follow|admitFollows/);
    assert.equal((await submit("/admin/follows/pull", { csrf })).status, 404);
    assert.equal((await submit("/admin/settings/leave-farcaster", { csrf, confirm: "The Cabin" })).status, 404);
  });

  test("the picture: uploaded on Settings, then in answers, at /icon, and on an invite's page", async () => {
    const upload = (bytes: Uint8Array, type: string) => {
      const form = new FormData();
      form.set("csrf", csrf);
      form.set("icon", new File([bytes], "icon", { type }));
      return fixture.network.fetch("/admin/icon", { method: "POST", redirect: "manual", headers: { cookie, origin: `http://${fixture.network.host}` }, body: form });
    };
    assert.equal((await as(alice).network()).icon, null);
    assert.equal((await fixture.network.fetch("/icon")).status, 404);

    const wrong = await upload(new TextEncoder().encode("not a picture"), "image/png");
    assert.equal(wrong.headers.get("location"), "/admin/settings?error=not-an-image");

    const saved = await upload(TEST_PNG, "image/png");
    assert.equal(saved.headers.get("location"), "/admin/settings?message=picture-saved");
    const link = (await as(bob).network()).icon;
    assert.match(link ?? "", new RegExp(`^http://${fixture.network.host}/icon\\?v=\\w+$`));
    const code = await as(alice).createInvite();
    assert.equal(((await (await fixture.network.fetch(`/api/v1/invites/${code.code}`)).json()) as { icon: string | null }).icon, link);

    const served = await fixture.network.fetch(new URL(link!).pathname + new URL(link!).search);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get("content-type"), "image/png");
    assert.match(served.headers.get("cache-control") ?? "", /immutable/);
    assert.ok(!new TextDecoder().decode(new Uint8Array(await served.arrayBuffer())).includes("secret place"), "metadata is stripped");

    const invitePage = await fixture.network.fetch(`/i/${code.code}`);
    assert.ok((await invitePage.text()).includes(`<img class="mark" src="${new URL(link!).pathname}${new URL(link!).search}"`));
    assert.match((await page("/admin/settings")).html, /Remove picture/);

    assert.equal((await submit("/admin/icon/remove", { csrf })).status, 303);
    assert.equal((await as(alice).network()).icon, null);
    assert.equal((await fixture.network.fetch("/icon")).status, 404);
    assert.match(await (await fixture.network.fetch(`/i/${code.code}`)).text(), /<div class="mark"/);
  });

  test("a GIF picture loses its comments and other application blocks", async () => {
    const file = gif(64);
    const form = new FormData();
    form.set("csrf", csrf);
    form.set("icon", new File([file.original], "icon.gif", { type: "image/gif" }));
    const saved = await fixture.network.fetch("/admin/icon", { method: "POST", redirect: "manual", headers: { cookie, origin: `http://${fixture.network.host}` }, body: form });
    assert.equal(saved.headers.get("location"), "/admin/settings?message=picture-saved");
    assert.deepEqual(new Uint8Array(await (await fixture.network.fetch("/icon")).arrayBuffer()), file.stripped);
    assert.equal((await submit("/admin/icon/remove", { csrf })).status, 303);
  });

  test("a form over the limit is refused by the bytes that arrive, whatever its Content-Length says", async () => {
    const settings = (pad: number) => new URLSearchParams({ csrf, name: "The Cabin", retention: "forever", pad: "x".repeat(pad) });
    const picture = (bytes: Uint8Array) => {
      const form = new FormData();
      form.set("csrf", csrf);
      form.set("icon", new File([bytes], "icon", { type: "image/png" }));
      return form;
    };
    const tooBig = new Uint8Array(2_000_000 + 32 * 1024);
    tooBig.set(TEST_PNG);

    // In pieces, with no Content-Length.
    assert.equal((await submitInPieces("/admin/settings", settings(20 * 1024))).status, 403);
    assert.equal((await submitInPieces("/admin/icon", picture(tooBig))).status, 403);
    // With a Content-Length that says it's short.
    assert.equal(await submitWithFalseLength("/admin/settings", settings(20 * 1024)), 403);
    assert.equal(await submitWithFalseLength("/admin/icon", picture(tooBig)), 403);
    assert.equal((await as(alice).network()).icon, null);

    // Under the limit, both still work.
    assert.equal(await submitWithFalseLength("/admin/settings", settings(0)), 303);
    const saved = await submitInPieces("/admin/icon", picture(TEST_PNG));
    assert.equal(saved.headers.get("location"), "/admin/settings?message=picture-saved");
    assert.notEqual((await as(alice).network()).icon, null);
    assert.equal((await submit("/admin/icon/remove", { csrf })).status, 303);
  });

  test("revoking a code with a broken % escape is not found, not a server error", async () => {
    const response = await submit("/admin/invites/%E0%A4/revoke", { csrf });
    assert.equal(response.status, 404);
    assert.match(await response.text(), /Not found/);
    assert.equal((await submit("/admin/nothing-here", { csrf })).status, 404);
  });

  test("Delete all posts asks for the network's name, then takes every post and reply and leaves the members", async () => {
    const post = await as(bob).post({ text: "Gone soon" });
    await as(alice).reply({ fid: bob.fid, hash: post }, { text: "Me too" });
    await as(alice).like({ fid: bob.fid, hash: post });
    const members = (await as(alice).members()).length;
    const message = (await as(bob).feed()).posts.find((found) => found.hash === post)!.message;
    const { name } = await as(alice).network();
    const settings = (await page("/admin/settings")).html;
    assert.ok(settings.includes(`Type “${name}” to confirm`));

    const wrong = await submit("/admin/settings/delete-posts", { csrf, confirm: "not the name" });
    assert.equal(wrong.headers.get("location"), "/admin/settings?error=confirm-name");
    assert.match((await page("/admin/settings?error=confirm-name")).html, /Type the network(&#39;|')s name to delete every post/);
    assert.ok((await as(alice).feed()).posts.some((found) => found.hash === post), "nothing went");

    const done = await submit("/admin/settings/delete-posts", { csrf, confirm: ` ${name.toUpperCase()} ` });
    assert.equal(done.headers.get("location"), "/admin/settings?message=deleted-all");
    assert.deepEqual((await as(alice).feed()).posts, []);
    assert.deepEqual((await as(alice).feed(undefined, { replies: true })).posts, []);
    assert.equal((await as(alice).members()).length, members, "members stay");
    assert.match((await page("/admin/log")).html, /deleted every post/);
    assert.ok(!(await page("/admin/settings")).html.includes('id="confirm-name"'), "nothing left to delete, so no form");
    // The same signed post can't come back.
    await rejects(as(bob).submit({ type: 1, fid: bob.fid, timestamp: 0, hash: post, bytes: Buffer.from(message!, "base64") }), 400, /deleted/);
  });

  test("signing out ends the cookie's session", async () => {
    const out = await submit("/admin/logout", { csrf });
    assert.equal(out.status, 200);
    assert.match(out.headers.get("set-cookie") ?? "", /Max-Age=0/);
    assert.equal((await page("/admin/members")).status, 401);
  });

  test("the admin signs themselves out everywhere only with a welcome-back link in hand, which gets them back", async () => {
    const link = new URL(await as(alice).adminLink());
    cookie = ((await fixture.network.fetch(link.pathname + link.search, { redirect: "manual" })).headers.get("set-cookie") ?? "").split(";")[0]!;
    assert.equal((await page("/admin/members")).status, 200);
    const refused = await submit(`/admin/members/${alice.fid}/sign-out`, { csrf });
    assert.equal(refused.headers.get("location"), "/admin/members?error=admin-needs-link");
    const made = await submit(`/admin/members/${alice.fid}/welcome-back`, { csrf, signOut: "1" });
    const code = /\/b#([A-Za-z0-9_-]{43})/.exec(await made.text())?.[1];
    assert.ok(code, "the link is on the page");
    assert.equal((await page("/admin/members")).status, 401);
    assert.equal(await as(alice).signIn(), "refused");

    const fresh = await NetworkClient.openWelcomeBack(fixture.network.host, code!);
    devices.set(alice.fid, fresh);
    assert.equal(await fresh.signIn(), "approved");
    assert.equal((await fresh.network()).you.role, "admin");
  });
});
