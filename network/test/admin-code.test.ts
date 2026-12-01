import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, test } from "node:test";
import { unstable_dev } from "wrangler";
import { NetworkClient } from "../client/client.ts";
import { testConfig } from "../client/local.ts";
import { rejects } from "./fixtures.ts";

/**
 * A network as `deploy.sh` makes one on an account without R2: an ADMIN_CODE secret, and no bucket.
 * Whoever opens an account with the code first is the admin, and nobody can post a picture. Then the
 * same database deployed with an ADMIN_FID, which no longer counts.
 */

const HOST = "localhost:1";
const CODE = "admin-code-0123456789";
const folder = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

const database = mkdtempSync(join(tmpdir(), "fatline-admin-code-"));
let worker: Awaited<ReturnType<typeof unstable_dev>> | undefined;

/** Runs the Worker on the same database, with these settings and no bucket. */
async function deploy(vars: Record<string, string>) {
  await worker?.stop();
  worker = await unstable_dev(folder("src/server/index.ts"), {
    config: testConfig({}, { bucket: false }),
    ip: "127.0.0.1",
    persistTo: database,
    logLevel: "error",
    vars: { NETWORK_HOST: HOST, ...vars },
    experimental: { disableExperimentalWarning: true },
  });
}

/** Whichever Worker is running now, whatever port it has. Signatures always name HOST. */
const send = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${worker!.port}${path}`, init);
const toWorker: typeof fetch = (input, init) => send(String(input).replace(`http://${HOST}`, ""), init);
const open = (username: string, invite: string) => NetworkClient.openAccount(HOST, { invite, username }, { fetch: toWorker });

before(async () => {
  await deploy({ ADMIN_CODE: CODE });
});

after(async () => {
  await worker?.stop();
  rmSync(database, { recursive: true, force: true });
});

describe("the admin code", () => {
  let admin: NetworkClient;

  test("shows as an invite from nobody, for anyone, that opens an account, before anyone uses it", async () => {
    const answer = await send(`/api/v1/invites/${CODE}`);
    assert.equal(answer.status, 200);
    const body = (await answer.json()) as Record<string, unknown>;
    assert.ok(typeof body.ticket === "string");
    assert.deepEqual({ ...body, ticket: undefined },
      { name: HOST, icon: null, invitedBy: null, forFid: null, forUsername: null, expires: null, accounts: true, ticket: undefined });
  });

  test("another code opens nothing", async () => {
    await rejects(open("stranger", "not-the-admin-code"), 404);
  });

  test("the first account opened with it runs the network", async () => {
    admin = await open("owner", CODE);
    assert.equal(await admin.signIn(), "approved");
    assert.equal((await admin.network()).you.role, "admin");
    assert.ok((await admin.log()).some((entry) => entry.action === "claimed with the admin code"));
  });

  test("after that it opens nothing, and the admin's next device comes in with their passkey", async () => {
    await rejects(open("later", CODE), 404);
    assert.equal((await send(`/api/v1/invites/${CODE}`)).status, 404);
    const phone = await NetworkClient.signInWithPasskey(HOST, await admin.makePasskey(), { fetch: toWorker });
    assert.equal(await phone.signIn(), "approved");
    assert.equal((await phone.network()).you.role, "admin");
  });

  test("without a bucket, the network takes no pictures, and says so", async () => {
    assert.equal((await admin.network()).maxPictures, 0);
    await rejects(admin.uploadImage(Uint8Array.of(0x89, 0x50, 0x4e, 0x47), "image/png"), 503, /Pictures are off/);
  });

  test("an ADMIN_FID left in a deploy counts for nothing: the admin is the one the network recorded", async () => {
    const member = await open("member", (await admin.createInvite()).code);
    await deploy({ ADMIN_CODE: CODE, ADMIN_FID: String(member.fid) });
    assert.equal(await member.signIn(), "approved");
    assert.equal((await member.network()).you.role, "member");
    assert.equal(await admin.signIn(), "approved");
    assert.equal((await admin.network()).you.role, "admin");
  });
});
