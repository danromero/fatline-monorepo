import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { alice, bob, useCabin } from "./fixtures.ts";

/**
 * GET /updates: what's new in the Fatline apps, as fatline.tech/updates.json lists it, passed on to the
 * network's own web app, whose content policy lets it reach nothing else (src/server/updates.ts).
 */

const fixture = useCabin();
const down = useCabin();
const off = useCabin({ UPDATES_URL: "off" });

const LIST = {
  updates: [
    { id: 12, platforms: ["web"], build: null, headline: "Web client now available", line: "", posted: 1795640700 },
    { id: 23, platforms: ["iphone"], build: 36, headline: "Pick your notifications", line: "Twice a day, all posts, or just replies.", posted: 1795900000 },
    { id: 20, platforms: ["web", "iphone", "web", "mac"], build: 36, headline: "Whole pictures", line: "One picture shows uncropped, as on X.", posted: 1795899000, extra: "dropped" },
    // Not shaped as an update, so left out.
    { id: 30, platforms: ["mac"], build: null, headline: "Nowhere", line: "", posted: 1795900500 },
    { id: 31, platforms: ["web"], build: null, headline: "", line: "No headline", posted: 1795900500 },
    { id: "32", platforms: ["web"], build: null, headline: "A string id", line: "", posted: 1795900500 },
    "not an update",
  ],
};

describe("what's new in the Fatline apps", () => {
  test("members read fatline.tech's list, held to its shape, newest first, and the network keeps a copy", async () => {
    fixture.network.outside.updates = LIST;
    const updates = await fixture.as(bob).updates();
    assert.deepEqual(updates, [
      { id: 23, platforms: ["iphone"], build: 36, headline: "Pick your notifications", line: "Twice a day, all posts, or just replies.", posted: 1795900000 },
      { id: 20, platforms: ["iphone", "web"], build: 36, headline: "Whole pictures", line: "One picture shows uncropped, as on X.", posted: 1795899000 },
      { id: 12, platforms: ["web"], build: null, headline: "Web client now available", line: "", posted: 1795640700 },
    ]);
    assert.deepEqual(await fixture.as(alice).updates(), updates);
    assert.equal(fixture.network.outside.updatesReads, 1);
  });

  test("is for members only", async () => {
    const response = await fixture.network.fetch("/api/v1/updates");
    assert.equal(response.status, 401);
  });

  test("gives none when fatline.tech doesn't answer, or when UPDATES_URL is off", async () => {
    down.network.outside.updatesDown = true;
    assert.deepEqual(await down.as(bob).updates(), []);
    off.network.outside.updates = LIST;
    assert.deepEqual(await off.as(bob).updates(), []);
    assert.equal(off.network.outside.updatesReads, 0);
  });
});
