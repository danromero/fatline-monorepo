import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { NetworkClient } from "../client/client.ts";
import { Ed25519Key, signLink, signSession } from "../client/keys.ts";
import type { Identity } from "../client/keys.ts";
import type { TestNetwork } from "../client/local.ts";
import { toHex } from "../src/protocol/protobuf.ts";
import { copiedPicture, oldMember, seededNetwork } from "./seeded.ts";
import type { OldMember } from "./seeded.ts";

/**
 * Leaving Farcaster (docs/NETWORK.md, Leaving Farcaster), now that the server has no Farcaster in it:
 * migration 44 does what Leave Farcaster on the admin pages did, for a network still on Farcaster when
 * this server first runs, and nothing for one that left before or never had Farcaster members. Then
 * what TestFlight builds 40 and 41 rely on: `leftFarcaster`, the 426 for apps that can't show it, and
 * the devices custody addresses approved, which keep joining with their approval in the body. On
 * databases laid down as an older deploy left them (seeded.ts), against the real Worker.
 */

const IPHONE = "iphone/0.4.0";
const now = () => Math.floor(Date.now() / 1000);

describe("a network still on Farcaster when this server first runs", () => {
  const dwr = oldMember(3, "dwr", { role: "admin", joined: 100 });
  const bob = oldMember(5, "bob", { joined: 200, farcasterMedia: "copied-picture-of-bob0" });
  const erin = oldMember(6, null, { joined: 250 });
  const carol = oldMember(7, "carol", { joined: 300 });
  // The fname server handed "carol" on before the daily check caught up: two members have it.
  const cara = oldMember(8, "Carol", { joined: 400 });
  const ada = oldMember(1_000_000_000_000, "ada", { joined: 500, identity: "network" });
  let network: TestNetwork;
  let admin: NetworkClient;
  let phone: NetworkClient;
  const host = () => network.host;
  const ask = (path: string, headers: Record<string, string> = {}, token?: string, method = "GET", body?: unknown) =>
    network.fetch(`/api/v1${path}`, {
      method,
      headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const join = (body: unknown) => ask("/join", {}, undefined, "POST", body);
  const left = async () => ((await (await ask("/")).json()) as { leftFarcaster?: number }).leftFarcaster;

  before(async () => {
    network = await seededNetwork([
      "INSERT INTO settings (key, value) VALUES ('name', 'Cabin'), ('admit_follows', 'on')",
      copiedPicture("copied-picture-of-bob0", 5),
      ...[dwr, bob, erin, carol, cara, ada].flatMap((member: OldMember) => member.rows),
      "INSERT INTO join_requests (fid, username, avatar, custody, requested, status) VALUES (11, 'kit', NULL, '0xkit', 600, 'pending')",
    ], { vars: { WEB: "on" } });
    admin = dwr.client(network);
    assert.equal(await admin.signIn(), "approved");
    phone = bob.client(network);
  });
  after(async () => {
    await network?.stop();
  });

  test("leaves it on its first request: GET / and GET /network say when, and the admin log says so", async () => {
    const when = (await left())!;
    assert.ok(Math.abs(when - now()) < 120, `left at ${when}`);
    assert.equal(await phone.signIn(), "approved", "a member signs in with the network key their device approved");
    assert.equal(((await phone.network()) as unknown as { leftFarcaster?: number }).leftFarcaster, when);
    const entry = (await admin.log()).find((item) => item.action === "left Farcaster");
    assert.equal(entry?.admin, null);
    assert.equal((await admin.network()).you.role, "admin", "the admin ADMIN_FID named is still the admin");
  });

  test("makes every member the network's own: a passkey and a welcome-back link let them in", async () => {
    const passkey = await phone.makePasskey("iPhone");
    const second = await NetworkClient.signInWithPasskey(host(), passkey);
    assert.equal(second.fid, bob.fid);
    assert.equal(await second.signIn(), "approved");
    const { code } = await admin.welcomeBack(carol.fid);
    const back = await NetworkClient.openWelcomeBack(host(), code);
    assert.equal(back.fid, carol.fid);
    assert.equal(await back.signIn(), "approved");
  });

  test("makes the copy of a member's Farcaster picture the picture they chose", async () => {
    const row = (await admin.members()).find((member) => member.fid === bob.fid)!;
    assert.ok(row.avatar, "bob has his picture");
    assert.equal(row.ownAvatar, true, "and it's his own now");
  });

  test("gives a name two members had to the one who had it first; the other shows by number", async () => {
    const names = new Map((await admin.members()).map((member) => [member.fid, member.username]));
    assert.equal(names.get(carol.fid), "carol");
    assert.equal(names.get(cara.fid), `!${cara.fid}`);
    assert.equal(names.get(erin.fid), `!${erin.fid}`, "a member with no name keeps none");
    assert.equal(names.get(ada.fid), "ada", "an account the network kept is as it was");
  });

  test("lets a device a custody address approved repair its key and approve a browser, its approval in the body as builds 40 and 41 send it", async () => {
    // A new network key, as after the key it had was let go.
    const repaired = NetworkClient.forNetwork(phone.identity, host());
    assert.ok(repaired.joinRequest().deviceApproval, "the custody approval goes with it");
    assert.equal(await repaired.join(), "approved");
    assert.equal(await repaired.signIn(), "approved");
    const hash = await repaired.post({ text: "From the repaired key" });
    assert.ok((await admin.feed()).posts.some((post) => post.hash === hash && post.fid === bob.fid));
    assert.equal((await admin.keyApproval(toHex(repaired.membership.networkKey.publicKey))).how, "custody");

    // A browser it approves, by a scan.
    const browser = Ed25519Key.random();
    assert.equal(await repaired.approveBrowser(browser.publicKey, "Safari on Mac"), "approved");
    const asked = await ask("/link", {}, undefined, "POST", signLink(host(), browser));
    assert.deepEqual(await asked.json(), { fid: bob.fid, status: "approved" });
    const session = await ask("/session", {}, undefined, "POST", { fid: bob.fid, networkKey: toHex(browser.publicKey), ...signSession(bob.fid, host(), browser) });
    assert.equal(session.status, 200, "and the browser signs in");
  });

  test("refuses a new device a custody address approved: left-farcaster", async () => {
    const stranger: Identity = { fid: bob.fid, custody: bob.custody, device: Ed25519Key.random(), approval: bob.approval };
    const request = NetworkClient.forNetwork(stranger, host()).joinRequest();
    const response = await join(request);
    assert.equal(response.status, 403);
    const body = (await response.json()) as { code: string; message: string };
    assert.equal(body.code, "left-farcaster");
    assert.match(body.message, /left Farcaster/);
    // One the network already took, with an approval that isn't the one it was taken with, still joins: it isn't checked.
    const known = { ...NetworkClient.forNetwork(phone.identity, host()).joinRequest(), deviceApproval: { issuedAt: 1, signature: "0x" + "00".repeat(65) } };
    assert.equal((await join(known)).status, 200);
    // And without one at all, as a script signing in as a network's made-up members does.
    const bare = NetworkClient.forNetwork({ ...phone.identity, custody: "", approval: { issuedAt: 0, signature: "" } }, host());
    assert.equal(bare.joinRequest().deviceApproval, undefined);
    assert.equal(await bare.join(), "approved");
  });

  test("turns away the apps that can't show it, and nobody else", async () => {
    const token = phone.membership.token;
    const old = await ask("/network", { "fatline-app": IPHONE, "fatline-features": "feedback-replies" }, token);
    assert.equal(old.status, 426);
    assert.equal(((await old.json()) as { message: string }).message, "Update Fatline to keep using Cabin.");
    const mac = await ask("/network", { "fatline-app": "mac/0.4.1" }, token);
    assert.equal(mac.status, 426);
    assert.match(((await mac.json()) as { message: string }).message, /^Fatline for Mac has ended\. Use Cabin on the web at /);
    assert.equal((await ask("/network", { "fatline-app": IPHONE, "fatline-features": "feedback-replies, left-farcaster" }, token)).status, 200);
    assert.equal((await ask("/network", {}, token)).status, 200, "the web app and scripts name no app");
    assert.equal((await ask("/", { "fatline-app": IPHONE })).status, 426);
    assert.equal((await ask("/join", { "fatline-app": IPHONE }, undefined, "POST", {})).status, 426);
  });

  test("says Left Farcaster on the admin pages' Settings, with no step to take", async () => {
    const html = (await (await admin.adminPages()).page("/admin/settings")).html;
    assert.match(html, /Left Farcaster/);
    assert.doesNotMatch(html, /leave-farcaster/);
  });

  test("stays left, and its members signed in, through the hourly job", async () => {
    const when = await left();
    await network.runHourly(now() + 3 * 86400);
    assert.equal(await left(), when);
    assert.equal(await phone.signIn(), "approved");
  });
});

describe("a network that left before this server", () => {
  let network: TestNetwork;
  after(async () => {
    await network?.stop();
  });

  test("keeps the time it left, and changes nothing", async () => {
    const dwr = oldMember(3, "dwr", { role: "admin", joined: 100, identity: "network" });
    network = await seededNetwork([...dwr.rows, "INSERT INTO settings (key, value) VALUES ('left_farcaster', '1796500000')"]);
    assert.equal(((await (await network.fetch("/api/v1/")).json()) as { leftFarcaster?: number }).leftFarcaster, 1796500000);
    const phone = dwr.client(network);
    assert.equal(await phone.signIn(), "approved");
    assert.ok(!(await phone.log()).some((entry) => entry.action === "left Farcaster"), "nothing logged this time");
  });
});

describe("a network that never had Farcaster members", () => {
  let network: TestNetwork;
  after(async () => {
    await network?.stop();
  });

  test("never says it left, and turns no app away for it", async () => {
    const owner = oldMember(1_000_000_000_000, "owner", { role: "admin", joined: 100, identity: "network" });
    network = await seededNetwork([...owner.rows, "INSERT INTO settings (key, value) VALUES ('admin_fid', '1000000000000')"]);
    const root = (await (await network.fetch("/api/v1/")).json()) as Record<string, unknown>;
    assert.deepEqual(root, { fatline: "network", version: 1, accounts: true, passkeys: true });
    const phone = owner.client(network);
    assert.equal(await phone.signIn(), "approved");
    assert.equal((await network.fetch("/api/v1/network", { headers: { "fatline-app": IPHONE, authorization: `Bearer ${phone.membership.token}` } })).status, 200);
    assert.ok(!(await phone.log()).some((entry) => entry.action === "left Farcaster"));
  });
});
