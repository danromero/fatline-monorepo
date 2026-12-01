import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { NetworkClient } from "../client/client.ts";
import { newPerson } from "../client/local.ts";
import { fromHex, toHex } from "../src/protocol/protobuf.ts";
import { accountSignatureIsValid, networkApprovalIsValid } from "../src/protocol/verify.ts";
import type { KeyApproval } from "../src/protocol/api.ts";
import { alice, bob, carol, rejects, useCabin } from "./fixtures.ts";

/**
 * GET /keys/{key}: what an app needs to check a post back to a device the network let in. Against the
 * real Worker on a local D1, with a network of this file's own.
 */

const fixture = useCabin();
const { as, joined } = fixture;

const keyOf = (client: NetworkClient) => toHex(client.membership.networkKey.publicKey);

/**
 * The checks the apps make: the device key approved the network key here, and the network says how it
 * let the device key in. For an invite's, the approval is the device's own, asking for its name.
 */
function checkOut(approval: KeyApproval, host: string, username: string) {
  const deviceKey = fromHex(approval.deviceKey)!;
  assert.ok(networkApprovalIsValid(host, approval.fid, deviceKey, fromHex(approval.key)!, { issued: approval.issued, signature: approval.signature }));
  assert.equal(approval.how, "invite");
  assert.ok(accountSignatureIsValid(host, username, deviceKey, approval.deviceApproval.issuedAt, approval.deviceApproval.signature));
}

describe("a post's key, for checking it", () => {
  test("answers how the key that signed a post was approved, back to the device the network let in", async () => {
    await as(bob).post({ text: "Check me" });
    const approval = await as(carol).keyApproval(keyOf(as(bob)));
    assert.equal(approval.fid, bob.fid);
    assert.equal(approval.key, keyOf(as(bob)));
    assert.equal(approval.deviceKey, toHex(as(bob).identity.device.publicKey));
    checkOut(approval, fixture.network.host, bob.username);
    // Upper-case hex in the path is the same key.
    assert.deepEqual(await as(carol).keyApproval(keyOf(as(bob)).toUpperCase().replace("0X", "0x")), approval);
  });

  test("a key that never posted, or no key at all, isn't found", async () => {
    // Carol has signed in but posted nothing.
    await rejects(as(bob).keyApproval(keyOf(as(carol))), 404, /No post here was signed with that key/);
    await rejects(as(bob).keyApproval("0x" + "ab".repeat(32)), 404);
    const answer = await fixture.network.fetch(`/api/v1/keys/0x${"ab".repeat(31)}`, { headers: { authorization: `Bearer ${as(bob).membership.token}` } });
    assert.equal(answer.status, 404);
  });

  test("only members can ask", async () => {
    await as(bob).post({ text: "Members only" });
    const answer = await fixture.network.fetch(`/api/v1/keys/${keyOf(as(bob))}`);
    assert.equal(answer.status, 401);
  });

  test("a key dropped for newer ones still answers for the posts it signed", async () => {
    const gus = newPerson("gus");
    assert.equal(await joined(gus, (await as(alice).createInvite()).code), "approved");
    assert.equal(await as(gus).signIn(), "approved");
    await as(gus).post({ text: "From my first key" });
    const first = keyOf(as(gus));
    // An account keeps 10 network keys, and of those someone is signed in with, the oldest goes first.
    for (let index = 0; index < 10; index++) {
      const again = NetworkClient.forNetwork(as(gus).identity, fixture.network.host);
      assert.equal(await again.join(), "approved");
      assert.equal(await again.signIn(), "approved");
    }
    await rejects(as(gus).signIn(), 401);
    checkOut(await as(bob).keyApproval(first), fixture.network.host, gus.username);
  });

  test("a key signed out everywhere still answers, since its posts stay", async () => {
    const hal = newPerson("hal");
    assert.equal(await joined(hal, (await as(alice).createInvite()).code), "approved");
    assert.equal(await as(hal).signIn(), "approved");
    await as(hal).post({ text: "Then I lost my phone" });
    const key = keyOf(as(hal));
    const answer = await fixture.network.fetch(`/api/v1/admin/members/${hal.fid}/sign-out`, {
      method: "POST", headers: { authorization: `Bearer ${as(alice).membership.token}` },
    });
    assert.equal(answer.status, 204);
    checkOut(await as(bob).keyApproval(key), fixture.network.host, hal.username);
  });

  test("someone removed takes their keys' approvals with their posts", async () => {
    const ivy = newPerson("ivy");
    assert.equal(await joined(ivy, (await as(alice).createInvite()).code), "approved");
    assert.equal(await as(ivy).signIn(), "approved");
    await as(ivy).post({ text: "Here for now" });
    const key = keyOf(as(ivy));
    await as(bob).keyApproval(key);
    await as(alice).removeMember(ivy.fid);
    await rejects(as(bob).keyApproval(key), 404);
  });
});
