import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Message } from "@farcaster/core";
import { NetworkClient, NetworkError } from "../client/client.ts";
import { Ed25519Key } from "../client/keys.ts";
import type { JoinRequest, SessionRequest } from "../src/protocol/api.ts";
import { fromHex } from "../src/protocol/protobuf.ts";
import { networkApprovalIsValid, sessionSignatureIsValid } from "../src/protocol/verify.ts";

const HOST = "friends.example.com";

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A stand-in server: records each request and answers from `answer`. */
function fakeServer(answer: (sent: Sent) => Response) {
  const sent: Sent[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const body = init.body instanceof Uint8Array ? init.body : init.body ? JSON.parse(String(init.body)) : undefined;
    const request = { url, method: init.method ?? "GET", headers, body };
    sent.push(request);
    return answer(request);
  }) as typeof globalThis.fetch;
  return { sent, fetch };
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

function newClient(answer: (sent: Sent) => Response) {
  const server = fakeServer(answer);
  const identity = { fid: 3, custody: "", device: Ed25519Key.random(), approval: { issuedAt: 0, signature: "" } };
  return { client: NetworkClient.forNetwork(identity, HOST, { fetch: server.fetch }), sent: server.sent };
}

describe("joining and signing in", () => {
  test("a join request carries approvals a server can check", async () => {
    const { client, sent } = await newClient(() => json({ status: "approved" }));
    assert.equal(await client.join({ invite: "ABC" }), "approved");
    const request = sent[0]!;
    assert.equal(request.url, `https://${HOST}/api/v1/join`);
    assert.equal(request.method, "POST");
    assert.equal(request.headers.authorization, undefined);
    const body = request.body as JoinRequest;
    assert.deepEqual(Object.keys(body).sort(), ["deviceKey", "fid", "invite", "networkApproval", "networkKey"], "no custody approval: the network took the device itself");
    const deviceKey = fromHex(body.deviceKey)!;
    assert.ok(networkApprovalIsValid(HOST, body.fid, deviceKey, fromHex(body.networkKey)!, body.networkApproval));
  });

  test("signing in keeps the token, and refusal comes back as a status", async () => {
    let status = 403;
    const { client, sent } = await newClient(() => (status === 200 ? json({ token: "t0ken", expires: 1 }) : json({ status: "refused" }, status)));
    assert.equal(await client.signIn(), "refused");
    status = 200;
    assert.equal(await client.signIn(), "approved");
    assert.equal(client.membership.token, "t0ken");
    const body = sent[1]!.body as SessionRequest;
    assert.ok(sessionSignatureIsValid(HOST, 3, fromHex(body.networkKey)!, body.issued, body.nonce, body.signature));
  });
});

describe("as a member", () => {
  test("posts go up as signed bytes with the token", async () => {
    const { client, sent } = await newClient((request) =>
      request.url.endsWith("/session") ? json({ token: "t0ken", expires: 1 }) : json({ hash: "0x" + "00".repeat(20) }),
    );
    await client.signIn();
    await client.post({ text: "Dinner at 7?", embeds: [{ url: "https://example.com/menu" }] });
    const request = sent[1]!;
    assert.equal(request.url, `https://${HOST}/api/v1/messages`);
    assert.equal(request.headers.authorization, "Bearer t0ken");
    assert.equal(request.headers["content-type"], "application/octet-stream");
    const message = Message.decode(request.body as Uint8Array);
    assert.equal(message.data?.castAddBody?.text, "Dinner at 7?");
    assert.deepEqual([...message.signer], [...client.membership.networkKey.publicKey]);
  });

  test("reads and changes reach the routes in the spec", async () => {
    const { client, sent } = await newClient((request) => {
      if (request.url.endsWith("/session")) return json({ token: "t", expires: 1 });
      if (request.url.endsWith("/members")) return json({ members: [] });
      if (request.url.endsWith("/admin-link")) return json({ url: "https://host/admin/login?x" });
      if (["PUT", "DELETE"].includes(request.method) || /reports|leave/.test(request.url)) return new Response(null, { status: 204 });
      return json({});
    });
    await client.signIn();
    await client.feed("c1");
    await client.thread("0x" + "ab".repeat(20));
    await client.activity();
    await client.activity("c2", { likes: true });
    await client.members();
    await client.network();
    await client.updateProfile({ displayName: "Dan" });
    await client.mute(12);
    await client.unmute(12);
    await client.report("0x" + "ab".repeat(20), "Not okay");
    await client.adminLink();
    await client.leave();
    assert.deepEqual(
      sent.slice(1).map((request) => `${request.method} ${request.url.replace(`https://${HOST}/api/v1`, "")}`),
      [
        "GET /feed?cursor=c1",
        `GET /posts/0x${"ab".repeat(20)}`,
        "GET /activity",
        "GET /activity?cursor=c2&likes=1",
        "GET /members",
        "GET /network",
        "PATCH /me",
        "PUT /mutes/12",
        "DELETE /mutes/12",
        "POST /reports",
        "POST /admin-link",
        "POST /leave",
      ],
    );
  });

  test("an error carries the server's message and status", async () => {
    const { client } = await newClient((request) =>
      request.url.endsWith("/session") ? json({ token: "t", expires: 1 }) : json({ message: "Too many requests. Try again later." }, 429),
    );
    await client.signIn();
    await assert.rejects(client.feed(), (error: unknown) => error instanceof NetworkError && error.status === 429 && /Too many/.test(error.message));
  });

  test("nothing is sent before signing in", async () => {
    const { client, sent } = await newClient(() => json({}));
    await assert.rejects(client.feed(), /Not signed in/);
    assert.equal(sent.length, 0);
  });
});
