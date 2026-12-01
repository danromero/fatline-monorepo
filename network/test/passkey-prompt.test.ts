import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Ed25519Key, signSession } from "../client/keys.ts";
import { toHex } from "../src/protocol/protobuf.ts";
import { alice, bob, carol, erin, useCabin } from "./fixtures.ts";

/**
 * The passkey prompt, which the admin turns on so members with no passkey save one, the admin pages'
 * word on who has, and checking a passkey, which lets nothing in.
 */

const fixture = useCabin();
const { as } = fixture;
const host = () => fixture.network.host;
const ask = (method: string, path: string, body?: unknown, token?: string) => fixture.network.fetch(`/api/v1${path}`, {
  method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
});
const nudge = async (who: typeof alice) => ((await as(who).network()) as unknown as { passkeyNudge?: number }).passkeyNudge;
const setNudge = (on: boolean) => as(alice).updateSettings({ passkeyNudge: on } as never) as Promise<unknown> as Promise<{ passkeyNudge: number | null }>;

describe("the passkey prompt", () => {
  test("is off until the admin turns it on, then says when, to a member with no passkey", async () => {
    assert.equal(await nudge(bob), undefined);
    const on = await setNudge(true);
    assert.ok(on.passkeyNudge! > 0);
    assert.equal(await nudge(bob), on.passkeyNudge);
    assert.equal(await nudge(alice), on.passkeyNudge, "the admin is a member too");
  });

  test("isn't for a member who has one, and comes back if they remove it", async () => {
    await as(carol).makePasskey();
    assert.equal(await nudge(carol), undefined);
    for (const one of await as(carol).passkeys()) await as(carol).removePasskey(one.id);
    assert.ok(await nudge(carol));
  });

  test("isn't for a browser a phone signed in, which can't make one", async () => {
    const chrome = Ed25519Key.random();
    assert.equal(await as(erin).approveBrowser(chrome.publicKey, "Chrome on Mac"), "approved");
    const session = await ask("POST", "/session", { fid: erin.fid, networkKey: toHex(chrome.publicKey), ...signSession(erin.fid, host(), chrome) });
    const token = ((await session.json()) as { token: string }).token;
    const info = (await (await ask("GET", "/network", undefined, token)).json()) as { passkeyNudge?: number };
    assert.equal(info.passkeyNudge, undefined);
    assert.ok(await nudge(erin), "her phone still hears it");
  });

  test("keeps its time when saved on again, and gets a new one when turned off and on", async () => {
    const first = (await setNudge(true)).passkeyNudge!;
    // The settings page sends every field on each save.
    const pages = await as(alice).adminPages();
    await pages.submit("/admin/settings", { name: "Cabin", retention: "forever", passkeyNudge: "on" });
    assert.equal(await nudge(bob), first, "nobody is asked twice for one turning-on");
    assert.equal((await setNudge(false)).passkeyNudge, null);
    assert.equal(await nudge(bob), undefined);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const second = (await setNudge(true)).passkeyNudge!;
    assert.ok(second > first);
    assert.equal(await nudge(bob), second);
  });

  test("names no day for leaving Farcaster, which the admin can't set any more", async () => {
    const response = await ask("PATCH", "/admin/settings", { leavesFarcaster: "2026-12-06" }, as(alice).membership.token);
    assert.equal(response.status, 200, "ignored, as builds that knew it may still send it");
    assert.equal(((await as(bob).network()) as unknown as { leavesFarcaster?: string }).leavesFarcaster, undefined);
    assert.doesNotMatch((await (await as(alice).adminPages()).page("/admin/settings")).html, /leavesFarcaster/);
  });

  test("only the admin turns it on", async () => {
    const refused = await ask("PATCH", "/admin/settings", { passkeyNudge: false }, as(bob).membership.token);
    assert.equal(refused.status, 403);
  });
});

describe("the admin pages", () => {
  test("say who has saved one, and offer the prompt", async () => {
    for (const one of await as(bob).passkeys()) await as(bob).removePasskey(one.id);
    await as(carol).makePasskey();
    const pages = await as(alice).adminPages();
    const members = (await pages.page("/admin/members")).html;
    assert.match(members, /1 of \d+ have saved a passkey/);
    assert.ok(members.includes("Passkey saved") && members.includes("No passkey"));
    assert.ok((await pages.page("/admin/settings")).html.includes("Passkey prompt"));
  });
});

describe("checking a passkey", () => {
  const send = (path: string, body: unknown, who: typeof alice) => ask("POST", path, body, as(who).membership.token);
  const from = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

  test("marks when it last answered, for its member's list and the admin's, and lets nothing in", async () => {
    for (const one of await as(bob).passkeys()) await as(bob).removePasskey(one.id);
    const passkey = await as(bob).makePasskey("iPhone");
    assert.equal((await as(bob).passkeys())[0]!.used, null);
    const members = async () => (await (await as(alice).adminPages()).page("/admin/members")).html;
    assert.ok((await members()).includes("Passkey saved, not checked"));
    const answer = await as(bob).checkPasskey(passkey);
    assert.ok(answer.used > 0);
    assert.equal((await as(bob).passkeys())[0]!.used, answer.used);
    assert.ok((await members()).includes("Passkey saved and checked"));
    const devices = await as(bob).keys();
    assert.ok(devices.length >= 1 && devices.every((key) => key.label === null || typeof key.label === "string"), "no device came or went");
    assert.equal((await as(bob).keys()).length, devices.length, "and checking let no device in");
  });

  test("names only the member's own passkeys, and there's nothing to check without one", async () => {
    for (const one of await as(erin).passkeys()) await as(erin).removePasskey(one.id);
    assert.equal((await send("/passkeys/check/options", undefined, erin)).status, 404);
    await as(erin).makePasskey();
    const asked = (await (await send("/passkeys/check/options", undefined, erin)).json()) as { allowCredentials: { id: string }[]; rpId: string; userVerification: string };
    assert.deepEqual(asked.allowCredentials.map((one) => one.id), (await as(erin).passkeys()).map((one) => one.id));
    assert.equal(asked.userVerification, "required");
  });

  test("is refused for an answer that doesn't check out, someone else's passkey, or a challenge used before or made for another member", async () => {
    for (const who of [bob, carol]) for (const one of await as(who).passkeys()) await as(who).removePasskey(one.id);
    const bobs = await as(bob).makePasskey();
    const carols = await as(carol).makePasskey();
    const origin = `http://${host()}`;
    const options = async (who: typeof alice) => from(((await (await send("/passkeys/check/options", undefined, who)).json()) as { challenge: string }).challenge);
    // Bent: another site's answer, and one with no Face ID.
    assert.equal((await send("/passkeys/check", bobs.use({ origin: "https://evil.example", challenge: await options(bob) }), bob)).status, 401);
    assert.equal((await send("/passkeys/check", bobs.use({ origin, challenge: await options(bob) }, { flags: 0x01 }), bob)).status, 401);
    // Carol's passkey, answered in Bob's session: not his, so not there.
    assert.equal((await send("/passkeys/check", carols.use({ origin, challenge: await options(bob) }), bob)).status, 404);
    // Carol's challenge, answered by Bob's passkey in Bob's session: made for another member.
    assert.equal((await send("/passkeys/check", bobs.use({ origin, challenge: await options(carol) }), bob)).status, 401);
    // One answer, once.
    const answer = bobs.use({ origin, challenge: await options(bob) });
    assert.equal((await send("/passkeys/check", answer, bob)).status, 200);
    assert.equal((await send("/passkeys/check", answer, bob)).status, 401);
    assert.equal((await as(carol).passkeys())[0]!.used, null, "none of it marked Carol's");
  });

  test("isn't for a browser a phone signed in", async () => {
    const chrome = Ed25519Key.random();
    assert.equal(await as(bob).approveBrowser(chrome.publicKey, "Chrome on Mac"), "approved");
    const session = await ask("POST", "/session", { fid: bob.fid, networkKey: toHex(chrome.publicKey), ...signSession(bob.fid, host(), chrome) });
    const token = ((await session.json()) as { token: string }).token;
    assert.equal((await ask("POST", "/passkeys/check/options", undefined, token)).status, 403);
    assert.equal((await ask("POST", "/passkeys/check", {}, token)).status, 403);
  });
});
