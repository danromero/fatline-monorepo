import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import { unstable_dev } from "wrangler";
import { NetworkClient } from "../client/client.ts";
import { ADMIN_CODE, testConfig } from "../client/local.ts";

/** A member's reads a minute, against the real Worker with READS turned down. The other tests raise every limit. */

const READS = 5;
const HOST = "localhost:1";
const folder = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
let worker: Awaited<ReturnType<typeof unstable_dev>> | undefined;

const send = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${worker!.port}${path}`, init);
const toWorker: typeof fetch = (input, init) => send(String(input).replace(`http://${HOST}`, ""), init);

before(async () => {
  worker = await unstable_dev(folder("src/server/index.ts"), {
    config: testConfig({ READS }),
    ip: "127.0.0.1",
    persist: false,
    logLevel: "error",
    vars: { ADMIN_CODE, NETWORK_HOST: HOST },
    experimental: { disableExperimentalWarning: true },
  });
});

after(async () => {
  await worker?.stop();
});

describe("a member's reads", () => {
  test("are limited a minute, and changes aren't", async () => {
    const client = await NetworkClient.openAccount(HOST, { invite: ADMIN_CODE, username: "owner" }, { fetch: toWorker });
    assert.equal(await client.signIn(), "approved");
    const seen: number[] = [];
    // Windows start on the minute, so one may roll over partway. Twice the limit, and one more, is always enough.
    for (let attempt = 0; attempt <= 2 * READS && !seen.includes(429); attempt++) {
      const response = await send("/api/v1/feed", { headers: { authorization: `Bearer ${client.membership.token}` } });
      await response.arrayBuffer();
      seen.push(response.status);
    }
    assert.equal(seen.at(-1), 429, `answered ${seen.join(", ")}`);
    assert.ok(seen.slice(0, -1).every((status) => status === 200), `answered ${seen.join(", ")}`);
    assert.ok(await client.post({ text: "Posting isn't a read" }));
  });
});
