import assert from "node:assert/strict";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { signSession } from "../client/keys.ts";
import { startNetwork } from "../client/local.ts";
import type { TestNetwork } from "../client/local.ts";
import type { NetworkClient } from "../client/client.ts";
import type { PostEmbed } from "../src/protocol/api.ts";
import { makePost } from "../src/protocol/messages.ts";
import { toHex } from "../src/protocol/protobuf.ts";
import { alice, findPost } from "./fixtures.ts";

/**
 * FORMER_HOSTS on a running network (moved.test.ts has each answer on its own). The network is at
 * `localhost:<port>`, so `127.0.0.1:<port>`, the same Worker by another name, stands in for the
 * address it had before.
 */

let network: TestNetwork;
let old: string;
let member: NetworkClient;
const HASH = `0x${"cd".repeat(20)}`;

before(async () => {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  old = `127.0.0.1:${port}`;
  network = await startNetwork({ port, vars: { FORMER_HOSTS: old, APPLE_APP_ID: "ABCDE12345.com.example.fatline" } });
  assert.equal(network.host, `localhost:${port}`);
  member = await network.open(alice);
  assert.equal(await member.signIn(), "approved");
});
after(async () => {
  await network?.stop();
});

const moved = (extra: Record<string, unknown> = {}) => ({ message: `This network moved to ${network.host}. Add it there in Fatline.`, code: "moved", ...extra, host: network.host });

describe("a network that moved, at its own address", () => {
  test("answers as usual", async () => {
    assert.equal((await network.fetch("/api/v1/")).status, 200);
    assert.equal((await network.fetch(`/p/${HASH}`, { redirect: "manual" })).status, 200);
    assert.equal((await network.fetch("/.well-known/apple-app-site-association")).status, 200);
  });

  test("takes a sign-in that names it, and refuses one that names the old address", async () => {
    const key = member.membership.networkKey;
    const send = (host: string) => network.fetch("/api/v1/session", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ fid: alice.fid, networkKey: toHex(key.publicKey), ...signSession(alice.fid, host, key) }),
    });
    assert.equal((await send(old)).status, 401);
    assert.equal((await send(network.host)).status, 200);
  });

  test("shows a link to a post written with the old address as that post", async () => {
    const first = await member.submit(await makePost(alice.fid, { text: "Before the move" }, member.membership.networkKey));
    const link = `https://${old}/p/${first}`;
    const second = await member.submit(await makePost(alice.fid, { text: "Look at this", embeds: [{ url: link }] }, member.membership.networkKey));
    const elsewhere = await member.submit(await makePost(alice.fid, { text: "And this", embeds: [{ url: `https://elsewhere.example/p/${first}` }] }, member.membership.networkKey));
    const { posts } = await member.feed(undefined, { replies: true });
    const [embed] = findPost(posts, second)!.embeds as PostEmbed[];
    assert.ok(embed?.type === "link");
    assert.equal(embed.url, link);
    assert.equal(embed.post?.hash, first);
    const [other] = findPost(posts, elsewhere)!.embeds as PostEmbed[];
    assert.ok(other?.type === "link" && other.post === undefined, "another network's link stays a link");
  });
});

describe("a network that moved, at the address it had before", () => {
  test("sends a page to the new one", async () => {
    for (const path of [`/p/${HASH}?x=1`, "/", "/admin"]) {
      const response = await fetch(`http://${old}${path}`, { redirect: "manual" });
      assert.equal(response.status, 308, path);
      assert.equal(response.headers.get("location"), `http://${network.host}${path}`);
    }
  });

  test("tells an app with no session where it went", async () => {
    for (const [method, path] of [["GET", "/api/v1/"], ["GET", "/api/v1/network"], ["POST", "/api/v1/join"]] as const) {
      const response = await fetch(`http://${old}${path}`, { method });
      assert.equal(response.status, 410, path);
      assert.deepEqual(await response.json(), moved());
    }
  });

  test("answers a signed-in app as signed out, then as no longer a member, even with a good session", async () => {
    const headers = { authorization: `Bearer ${member.membership.token}` };
    assert.equal((await network.fetch("/api/v1/feed", { headers })).status, 200, "the session is good at the new address");
    for (const [method, path] of [["GET", "/api/v1/feed"], ["POST", "/api/v1/leave"]] as const) {
      const response = await fetch(`http://${old}${path}`, { method, headers });
      assert.equal(response.status, 401, path);
      assert.deepEqual(await response.json(), moved());
    }
    const key = member.membership.networkKey;
    const signIn = await fetch(`http://${old}/api/v1/session`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ fid: alice.fid, networkKey: toHex(key.publicKey), ...signSession(alice.fid, old, key) }),
    });
    assert.equal(signIn.status, 403);
    assert.deepEqual(await signIn.json(), moved({ status: "refused" }));
    assert.equal((await network.fetch("/api/v1/feed", { headers })).status, 200, "and nothing there changed: leaving didn't happen");
  });

  test("retires the web app's worker, and has no file for Apple", async () => {
    const worker = await fetch(`http://${old}/sw.js`, { redirect: "manual" });
    assert.equal(worker.status, 200);
    assert.match(await worker.text(), /registration\.unregister\(\)/);
    assert.equal((await fetch(`http://${old}/.well-known/apple-app-site-association`, { redirect: "manual" })).status, 404);
  });
});
