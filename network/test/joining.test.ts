import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { NetworkClient } from "../client/client.ts";
import { Ed25519Key, signSession } from "../client/keys.ts";
import type { Identity } from "../client/keys.ts";
import { toHex } from "../src/protocol/protobuf.ts";
import { ADMIN_CODE, newPerson } from "../client/local.ts";
import { alice, bob, carol, rejects, useNetwork } from "./fixtures.ts";

/**
 * Joining a network: the admin code, invites, a second device, and sign-ins. Every account is one the
 * network keeps, opened with an invite. Against the real Worker on a local D1, with a network of this file's own.
 */

const fixture = useNetwork();
const { as, joined } = fixture;
const host = () => fixture.network.host;

describe("joining", () => {
  test("the server says what it is, that it keeps accounts and takes passkeys, and nothing about the network", async () => {
    assert.deepEqual(await (await fixture.network.fetch("/api/v1/")).json(), { fatline: "network", version: 1, accounts: true, passkeys: true });
  });

  test("the admin code's account runs the network", async () => {
    assert.equal(await joined(alice), "approved");
    assert.equal(await as(alice).signIn(), "approved");
    const info = await as(alice).network();
    assert.equal(info.name, fixture.network.host);
    assert.equal(info.you.role, "admin");
    assert.equal(info.you.username, "alice");
  });

  test("an invite code opens an account, and a one-use code is then spent", async () => {
    await as(alice).updateSettings({ name: "Cabin" });
    const invite = await as(alice).createInvite({ code: "CABIN-01" });
    const answer = (await (await fixture.network.fetch("/api/v1/invites/CABIN-01")).json()) as Record<string, unknown>;
    assert.ok(typeof answer.ticket === "string");
    assert.deepEqual({ ...answer, ticket: undefined },
      { name: "Cabin", icon: null, invitedBy: "alice", forFid: null, forUsername: null, expires: null, accounts: true, ticket: undefined });
    assert.equal(await joined(bob, invite.code), "approved");
    assert.equal(await as(bob).signIn(), "approved");
    assert.equal((await fixture.network.fetch("/api/v1/invites/CABIN-01")).status, 404);
    const spent = (await as(alice).invites()).find((code) => code.code === "CABIN-01")!;
    assert.deepEqual([spent.used, spent.usesLeft], [1, 0]);
  });

  test("a code with a broken % escape is not found, not a server error", async () => {
    for (const code of ["%E0%A4", "%", "abc%zz"]) {
      const response = await fixture.network.fetch(`/api/v1/invites/${code}`);
      assert.equal(response.status, 404, code);
      assert.match(((await response.json()) as { message: string }).message, /isn't valid/);
    }
  });

  test("a code the admin types is at least 8 characters", async () => {
    await rejects(as(alice).createInvite({ code: "SHORT-1" }), 400, /8 to 128 characters/);
    await rejects(as(alice).createInvite({ code: "A" }), 400, /8 to 128 characters/);
    assert.equal((await as(alice).createInvite({ code: "  LONGER-1  " })).code, "LONGER-1");
    assert.equal((await as(alice).createInvite()).code.length, 10, "made-up codes are 10");
  });

  test("an invite is for whoever has it: one for a Farcaster account can't be made", async () => {
    const response = await fixture.network.fetch("/api/v1/admin/invites", {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${as(alice).membership.token}` }, body: JSON.stringify({ for: "@sam" }),
    });
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { code: string }).code, "invite-for-gone");
  });

  test("a spent or unknown code, or the admin code once used, opens nothing", async () => {
    await rejects(fixture.network.open(carol, "CABIN-01"), 404, /already used/);
    await rejects(fixture.network.open(carol, "NOPE-NOPE"), 404, /isn't valid/);
    await rejects(fixture.network.open(carol, ADMIN_CODE), 404);
  });

  test("two people can't both spend a one-use code", async () => {
    const code = await as(alice).createInvite();
    const [one, two] = [newPerson("one"), newPerson("two")];
    const results = await Promise.allSettled([fixture.network.open(one, code.code), fixture.network.open(two, code.code)]);
    assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
    const winner = results[0]!.status === "fulfilled" ? one : two;
    // Tidy up, so later tests see only the members they expect.
    await as(alice).removeMember(winner.fid);
    await as(alice).unblock(winner.fid);
  });

  test("a device the network doesn't know joins nobody, and a recovery phrase's approval is refused", async () => {
    const stranger: Identity = { fid: bob.fid, custody: "", device: Ed25519Key.random(), approval: { issuedAt: 0, signature: "" } };
    await rejects(NetworkClient.forNetwork(stranger, host()).join(), 401, /doesn't know that device/);
    const phrased: Identity = { ...stranger, custody: "0x" + "ab".repeat(20), approval: { issuedAt: 1, signature: "0x" + "11".repeat(65) } };
    const refused = await fixture.network.fetch("/api/v1/join", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(NetworkClient.forNetwork(phrased, host()).joinRequest()),
    });
    assert.equal(refused.status, 403);
    const body = (await refused.json()) as { code: string; message: string };
    assert.equal(body.code, "left-farcaster");
    assert.match(body.message, /no Farcaster accounts/, "this network never had any");
  });

  test("an approval for another network is refused", async () => {
    const elsewhere = NetworkClient.forNetwork(as(bob).identity, "other.example.com");
    const sent = elsewhere.joinRequest();
    const response = await fixture.network.fetch("/api/v1/join", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(sent) });
    assert.equal(response.status, 401);
  });

  test("a member's device approves a new network key of its own", async () => {
    const again = NetworkClient.forNetwork(as(bob).identity, host());
    assert.equal(await again.join(), "approved");
    assert.equal(await again.signIn(), "approved");
    assert.equal((await again.network()).you.fid, bob.fid);
  });

  test("a second device of a member gets in with their passkey", async () => {
    const second = await fixture.device(bob);
    assert.equal(await second.signIn(), "approved");
    assert.equal((await second.network()).you.fid, bob.fid);
  });

  test("a sign-in signature works once", async () => {
    const client = as(bob);
    const signed = signSession(bob.fid, fixture.network.host, client.membership.networkKey);
    const body = JSON.stringify({ fid: bob.fid, networkKey: toHex(client.membership.networkKey.publicKey), ...signed });
    const send = () => fixture.network.fetch("/api/v1/session", { method: "POST", headers: { "content-type": "application/json" }, body });
    assert.equal((await send()).status, 200);
    assert.equal((await send()).status, 401);
  });

  test("members and admin routes need signing in, and admin routes need the admin", async () => {
    assert.equal((await fixture.network.fetch("/api/v1/feed")).status, 401);
    assert.equal((await fixture.network.fetch("/api/v1/feed", { headers: { authorization: "Bearer not-a-real-token-at-all" } })).status, 401);
    await rejects(as(bob).invites(), 403, /Only the admin/);
  });

  test("join requests are gone: the admin's count is none, and their routes aren't there", async () => {
    const token = as(alice).membership.token;
    const asked = await fixture.network.fetch("/api/v1/admin/requests", { headers: { authorization: `Bearer ${token}` } });
    assert.deepEqual(await asked.json(), { requests: [] }, "builds 40 and 41 still ask");
    for (const path of [`/admin/requests/${bob.fid}/approve`, `/admin/requests/${bob.fid}/refuse`, "/admin/follows/pull", "/admin/leave-farcaster"]) {
      const response = await fixture.network.fetch(`/api/v1${path}`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
      assert.equal(response.status, 404, path);
    }
    assert.equal((await fixture.network.fetch("/api/v1/admin/lookup?username=sam", { headers: { authorization: `Bearer ${token}` } })).status, 404);
  });
});
