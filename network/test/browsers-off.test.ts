import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Ed25519Key, signLink } from "../client/keys.ts";
import { toHex } from "../src/protocol/protobuf.ts";
import { bob, useCabin } from "./fixtures.ts";

/** A network without WEB=on, as every network is unless its admin sets it: browsers can't ask or sign in by link. */

const fixture = useCabin();
const { as } = fixture;

describe("browsers, on a network without them", () => {
  test("answers 404 to POST /link and to /w/ links, and says nothing of the web", async () => {
    const key = Ed25519Key.random();
    const asked = await fixture.network.fetch("/api/v1/link", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(signLink(fixture.network.host, key)),
    });
    assert.equal(asked.status, 404);
    assert.equal((await fixture.network.fetch(`/w/${toHex(key.publicKey)}`)).status, 404);
    assert.equal((await as(bob).network()).web, undefined);
  });

  test("still lists a member's own keys, and ends one", async () => {
    const extra = Ed25519Key.random();
    assert.equal(await as(bob).approveBrowser(extra.publicKey, "Another key"), "approved");
    assert.deepEqual((await as(bob).keys()).map((entry) => entry.label), ["Another key", null]);
    await as(bob).endKey(toHex(extra.publicKey));
    assert.deepEqual((await as(bob).keys()).map((entry) => entry.label), [null]);
  });
});
