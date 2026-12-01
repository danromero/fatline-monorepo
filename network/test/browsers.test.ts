import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Ed25519Key, signLink, signSession } from "../client/keys.ts";
import { newPerson } from "../client/local.ts";
import type { ActivityPage, KeyApproval, LinkAnswer, NetworkInfo } from "../src/protocol/api.ts";
import { linkText, unixTime } from "../src/protocol/approvals.ts";
import { makePost } from "../src/protocol/messages.ts";
import { fromHex, toHex } from "../src/protocol/protobuf.ts";
import { networkApprovalIsValid } from "../src/protocol/verify.ts";
import { appSiteAssociation } from "../src/server/links.ts";
import { alice, bob, carol, findPost, rejects, useCabin } from "./fixtures.ts";

/**
 * Browsers (docs/NETWORK.md, Browsers): a key a browser holds, approved by a member's device, which
 * the browser then asks about and signs in with. Against the real Worker on a local D1, with a network
 * of this file's own and WEB=on.
 */

const fixture = useCabin({ WEB: "on" });
const { as, joined } = fixture;

const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const host = () => fixture.network.host;
const hex = (key: Ed25519Key) => toHex(key.publicKey);

/** POST /link, as the browser holding `key` would ask. */
const ask = (key: Ed25519Key, body: object = signLink(host(), key)) => fixture.network.fetch("/api/v1/link", json(body));

/** POST /session with a browser's key, which has no device of its own. Answers the response. */
const signIn = (fid: number, key: Ed25519Key) =>
  fixture.network.fetch("/api/v1/session", json({ fid, networkKey: hex(key), ...signSession(fid, host(), key) }));

const call = (token: string, method: string, path: string, init: RequestInit = {}) =>
  fixture.network.fetch(`/api/v1${path}`, { ...init, method, headers: { authorization: `Bearer ${token}`, ...init.headers } });

describe("a browser", () => {
  const chrome = Ed25519Key.random();
  let token = "";
  let posted = "";

  test("isn't linked until a device approves its key", async () => {
    const response = await ask(chrome);
    assert.equal(response.status, 404);
    assert.equal(((await response.json()) as { code: string }).code, "not-linked");
  });

  test("learns whose key it is once a member's device approves it, and signs in", async () => {
    assert.equal(await as(bob).approveBrowser(chrome.publicKey, "  Chrome on Mac "), "approved");
    const answer = await ask(chrome);
    assert.equal(answer.status, 200);
    assert.deepEqual((await answer.json()) as LinkAnswer, { fid: bob.fid, status: "approved" });

    const session = await signIn(bob.fid, chrome);
    assert.equal(session.status, 200);
    token = ((await session.json()) as { token: string }).token;
    const network = (await (await call(token, "GET", "/network")).json()) as NetworkInfo;
    assert.equal(network.you.fid, bob.fid);
    assert.equal(network.web, true);
  });

  test("posts as that member, and the post checks out back to the device that approved it", async () => {
    const message = await makePost(bob.fid, { text: "Sent from a browser" }, chrome, new Date());
    const sent = await call(token, "POST", "/messages", { body: message.bytes as RequestInit["body"], headers: { "content-type": "application/octet-stream" } });
    assert.ok(sent.ok, `sending answered ${sent.status}`);
    posted = ((await sent.json()) as { hash: string }).hash;
    assert.equal(findPost((await as(carol).feed()).posts, posted)?.fid, bob.fid);

    const approval = (await as(carol).keyApproval(hex(chrome))) as KeyApproval;
    assert.equal(approval.fid, bob.fid);
    assert.equal(approval.deviceKey, toHex(as(bob).identity.device.publicKey));
    assert.ok(networkApprovalIsValid(host(), bob.fid, fromHex(approval.deviceKey)!, chrome.publicKey, { issued: approval.issued, signature: approval.signature }));
  });

  test("is the only one who can ask about its key", async () => {
    const other = Ed25519Key.random();
    const forged = { ...signLink(host(), other), networkKey: hex(chrome) };
    assert.equal((await ask(chrome, forged)).status, 401);

    const issued = unixTime();
    const nonce = "0x" + "ab".repeat(16);
    const elsewhere = { networkKey: hex(chrome), issued, nonce, signature: chrome.signText(linkText("other.example", chrome.publicKey, issued, nonce)) };
    assert.equal((await ask(chrome, elsewhere)).status, 401, "signed for another network");

    const late = signLink(host(), chrome, new Date(Date.now() - 6 * 60 * 1000));
    const stale = await ask(chrome, late);
    assert.equal(stale.status, 401);
    assert.match(((await stale.json()) as { message: string }).message, /clock/);

    assert.equal((await ask(chrome, { networkKey: hex(chrome) })).status, 400);
  });

  test("is listed with its name among the member's keys, on every device", async () => {
    const fromPhone = await as(bob).keys();
    assert.deepEqual(fromPhone.map((key) => [key.key, key.label, key.current, key.signedIn]), [
      [hex(chrome), "Chrome on Mac", false, true],
      [toHex(as(bob).membership.networkKey.publicKey), null, true, true],
    ]);
    assert.ok(fromPhone.every((key) => key.added > 0));

    const fromBrowser = ((await (await call(token, "GET", "/me/keys")).json()) as { keys: { key: string; current: boolean }[] }).keys;
    assert.deepEqual(fromBrowser.map((key) => key.current), [true, false]);
    assert.ok(!(await as(carol).keys()).some((key) => key.key === hex(chrome)), "nobody else sees it");
  });

  test("is a line in the member's Activity on every device, for an app that asks", async () => {
    assert.equal((await as(bob).activity()).browsers, undefined, "an app that doesn't ask gets what it always did");
    const fromPhone = (await as(bob).activity(undefined, { browsers: true })).browsers!;
    assert.deepEqual(fromPhone.map((note) => [note.key, note.label, note.ended]), [[hex(chrome), "Chrome on Mac", null]]);
    assert.ok(Math.abs(fromPhone[0]!.added - unixTime()) < 120);

    const fromBrowser = (await (await call(token, "GET", "/activity?browsers=1")).json()) as ActivityPage;
    assert.deepEqual(fromBrowser.browsers, fromPhone, "the browser gets its own key too, and leaves it out itself");
    assert.deepEqual((await as(carol).activity(undefined, { browsers: true })).browsers, [], "nobody else's Activity has it");
  });

  test("moves the Activity an app has kept, though no post changed", async () => {
    const first = await call(token, "GET", "/activity?browsers=1");
    const tag = first.headers.get("etag")!;
    assert.equal((await call(token, "GET", "/activity?browsers=1", { headers: { "if-none-match": tag } })).status, 304);

    const safari = Ed25519Key.random();
    assert.equal(await as(bob).approveBrowser(safari.publicKey, "Safari on Mac"), "approved");
    const second = await call(token, "GET", "/activity?browsers=1", { headers: { "if-none-match": tag } });
    assert.equal(second.status, 200);
    assert.deepEqual(((await second.json()) as ActivityPage).browsers!.map((note) => note.label).sort(), ["Chrome on Mac", "Safari on Mac"]);

    // Signed out, it stays in the list with when, so a browser can't sign in, read, and leave no trace.
    const tagged = second.headers.get("etag")!;
    await as(bob).endKey(hex(safari));
    const third = await call(token, "GET", "/activity?browsers=1", { headers: { "if-none-match": tagged } });
    assert.equal(third.status, 200);
    const ended = ((await third.json()) as ActivityPage).browsers!.find((note) => note.key === hex(safari))!;
    assert.ok(ended.ended !== null && Math.abs(ended.ended - unixTime()) < 120);
  });

  test("can't sign the phone out, only browsers", async () => {
    const phone = toHex(as(bob).membership.networkKey.publicKey);
    const refused = await call(token, "DELETE", `/me/keys/${phone}`);
    assert.equal(refused.status, 403);
    assert.match(((await refused.json()) as { message: string }).message, /from the app/);
    assert.equal((await as(bob).network()).you.fid, bob.fid, "the phone is still signed in");

    const other = Ed25519Key.random();
    assert.equal(await as(bob).approveBrowser(other.publicKey, "Firefox on Windows"), "approved");
    assert.equal((await call(token, "DELETE", `/me/keys/${hex(other)}`)).status, 204);
  });

  test("is a member there even when the admin approved it", async () => {
    const edge = Ed25519Key.random();
    assert.equal(await as(alice).approveBrowser(edge.publicKey, "Edge on Windows"), "approved");
    const session = await signIn(alice.fid, edge);
    const admins = ((await session.json()) as { token: string }).token;
    assert.equal((await call(admins, "GET", "/network")).status, 200);
    assert.equal((await call(admins, "GET", "/admin/invites")).status, 403);
    assert.equal((await call(admins, "POST", "/admin-link")).status, 403);
    assert.equal(((await (await call(admins, "GET", "/activity?inbox=1")).json()) as ActivityPage).inbox, undefined);
    // The admin's phone is the admin still.
    assert.ok(Array.isArray(await as(alice).invites()));
    await as(alice).endKey(hex(edge));
  });

  test("takes a name of one line, at most 64 characters", async () => {
    const key = () => Ed25519Key.random().publicKey;
    await rejects(as(bob).approveBrowser(key(), "Chrome\non Mac"), 400, /one line/);
    await rejects(as(bob).approveBrowser(key(), "Chrome\u202e on Mac"), 400, /one line/);
    await rejects(as(bob).approveBrowser(key(), "x".repeat(65)), 400, /64/);
    const unnamed = key();
    assert.equal(await as(bob).approveBrowser(unnamed, "   "), "approved");
    assert.equal((await as(bob).keys()).find((entry) => entry.key === toHex(unnamed))?.label, null);
    await as(bob).endKey(toHex(unnamed));
  });

  test("is signed out for good when the member ends its key from another device", async () => {
    await rejects(as(carol).endKey(hex(chrome)), 404, /your keys/);
    assert.equal((await call(token, "GET", "/network")).status, 200, "someone else's try changed nothing");

    await as(bob).endKey(hex(chrome));
    assert.equal((await call(token, "GET", "/network")).status, 401);
    assert.equal((await ask(chrome)).status, 403);
    assert.equal((await signIn(bob.fid, chrome)).status, 403);
    await rejects(as(bob).approveBrowser(chrome.publicKey, "Chrome on Mac"), 401, /new network key/);
    await rejects(as(bob).endKey(hex(chrome)), 404);
    assert.ok(!(await as(bob).keys()).some((key) => key.key === hex(chrome)));

    // The phone that approved it stays signed in, and what the browser posted stays and still checks out.
    assert.equal((await as(bob).network()).you.fid, bob.fid);
    assert.ok(findPost((await as(carol).feed()).posts, posted));
    assert.equal(((await as(carol).keyApproval(hex(chrome))) as KeyApproval).fid, bob.fid);
  });

  test("ending the phone's own key signs the phone out", async () => {
    const ivy = newPerson("ivy");
    const code = await as(alice).createInvite();
    assert.equal(await joined(ivy, code.code), "approved");
    assert.equal(await as(ivy).signIn(), "approved");
    await as(ivy).endKey(toHex(as(ivy).membership.networkKey.publicKey));
    await rejects(as(ivy).network(), 401);
  });

  test("doesn't push the phone's key out, however many browsers sign in", async () => {
    const nora = newPerson("nora");
    const code = await as(alice).createInvite();
    assert.equal(await joined(nora, code.code), "approved");
    assert.equal(await as(nora).signIn(), "approved");
    // Twelve browsers, each approved and none signed in: codes that were scanned and left.
    const browsers = Array.from({ length: 12 }, () => Ed25519Key.random());
    for (const browser of browsers) assert.equal(await as(nora).approveBrowser(browser.publicKey, "Safari on Mac"), "approved");
    assert.equal((await as(nora).network()).you.fid, nora.fid, "the phone's session still stands");
    assert.equal(await as(nora).signIn(), "approved", "and its key still signs in");
    const kept = await as(nora).keys();
    assert.equal(kept.length, 10);
    assert.ok(kept.some((key) => key.label === null), "the phone's key is among the ten kept");
    // The newest browser is in, and can sign in; the oldest ones made room.
    assert.equal((await signIn(nora.fid, browsers.at(-1)!)).status, 200);
    assert.equal((await ask(browsers[0]!)).status, 404);
  });
});

describe("a browser's sign-in link", () => {
  const key = "0x" + "c4".repeat(32);

  test("shows a page that opens the app with the key, where no app took the link", async () => {
    const response = await fixture.network.fetch(`/w/${key.toUpperCase().replace("0X", "0x")}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-security-policy") ?? "", /^default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const page = await response.text();
    assert.ok(page.includes(`href="fatline://open?network=${encodeURIComponent(host())}&amp;web=${key}"`), page);
  });

  test("passes on a name and an invite only when each is shaped as one", async () => {
    const page = async (query: string) => (await fixture.network.fetch(`/w/${key}?${query}`)).text();
    assert.ok((await page("name=Chrome%20on%20Mac&invite=abc-123")).includes(`web=${key}&amp;name=Chrome%20on%20Mac&amp;invite=abc-123"`));
    assert.ok((await page("name=Chrome%20on%20Mac&t=1795600000&invite=abc-123")).includes(`web=${key}&amp;name=Chrome%20on%20Mac&amp;t=1795600000&amp;invite=abc-123"`));
    assert.ok((await page("t=soon")).includes(`web=${key}"`));
    assert.ok((await page(`t=${"1".repeat(12)}`)).includes(`web=${key}"`));
    const odd = await page(`name=${encodeURIComponent('"><script>alert(1)</script>')}&invite=${encodeURIComponent("a b")}`);
    assert.ok(odd.includes(`web=${key}&amp;name=%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E"`), odd);
    assert.ok(!odd.includes("<script>alert"));
    assert.ok(!odd.includes("invite="));
    assert.ok((await page(`name=${encodeURIComponent("two\nlines")}`)).includes(`web=${key}"`));
    assert.ok((await page(`name=${"x".repeat(65)}`)).includes(`web=${key}"`));
  });

  test("can't be shown inside another site's page", async () => {
    const page = await fixture.network.fetch(`/w/0x${"c4".repeat(32)}`);
    assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  });

  test("is only a whole key, by GET", async () => {
    assert.equal((await fixture.network.fetch("/w/0x1234")).status, 404);
    assert.equal((await fixture.network.fetch(`/w/${key}/more`)).status, 404);
    assert.equal((await fixture.network.fetch(`/w/${key}`, { method: "POST" })).status, 404);
  });

  test("is in Apple's association file only with WEB=on", async () => {
    const APP = "ABCDE12345.com.example.fatline";
    const paths = async (env: { APPLE_APP_ID: string; WEB?: string }) =>
      ((await appSiteAssociation(env)!.json()) as { applinks: { details: { components: { "/": string }[] }[] } }).applinks.details[0]!.components.map((part) => part["/"]);
    assert.deepEqual(await paths({ APPLE_APP_ID: APP, WEB: "on" }), ["/p/*", "/i/*", "/w/*"]);
    assert.deepEqual(await paths({ APPLE_APP_ID: APP }), ["/p/*", "/i/*"]);
    assert.deepEqual(await paths({ APPLE_APP_ID: APP, WEB: "off" }), ["/p/*", "/i/*"]);
  });
});
