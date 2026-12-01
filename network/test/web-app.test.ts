import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { alice, bob, useCabin, useNetwork } from "./fixtures.ts";

/**
 * The web app as the Worker serves it (docs/NETWORK.md, Browsers): its pages on a computer, a pointer
 * to the iPhone app on a phone, and its files. Against the
 * real Worker with the app as `npm run build:web` leaves it, which `npm test` runs first.
 */

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1";
const HASH = "0x" + "ab".repeat(20);

/** The app's content policy, spelled out here so a change to it is a change to this test. */
const WEB_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; connect-src 'self'; " +
  "worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const fixture = useCabin({ WEB: "on" });
const off = useNetwork();
const get = (path: string, agent = MAC, network = fixture.network) => network.fetch(path, { headers: { "user-agent": agent }, redirect: "manual" });

before(() => {
  assert.ok(existsSync(fileURLToPath(new URL("../web/dist/index.html", import.meta.url))), "Build the web app first: npm run build:web");
});

describe("the web app, on a computer", () => {
  test("says nothing of a place to manage the network without ADMIN_URL", async () => {
    assert.equal((await fixture.as(alice).network()).manage, undefined);
  });

  test("is one document at each of its addresses, which loads only its own files", async () => {
    for (const path of ["/", "/activity", `/activity/p/${HASH}`, "/activity/updates", "/members", "/members/1002", "/settings", "/settings/browsers", "/settings/passkeys", "/settings/profile", "/settings/leave", "/settings/updates", `/p/${HASH}`, "/i/some-code"]) {
      const response = await get(path);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8", path);
      assert.equal(response.headers.get("content-security-policy"), WEB_CSP, path);
      assert.equal(response.headers.get("cache-control"), "no-cache", path);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
      assert.match(await response.text(), /<script type="module" crossorigin src="\/app\/index-[A-Za-z0-9_-]+\.js"><\/script>/, path);
    }
    assert.ok(!WEB_CSP.includes("unsafe"), "nothing inline, nothing evaluated");
  });

  test("serves its files as never changing, and its service worker as always asked for", async () => {
    const page = await (await get("/")).text();
    const files = [...page.matchAll(/"(\/app\/[A-Za-z0-9._-]+)"/g)].map((match) => match[1]!);
    assert.ok(files.some((file) => file.endsWith(".js")) && files.some((file) => file.endsWith(".css")), page);
    for (const file of files) {
      const response = await get(file);
      assert.equal(response.status, 200, file);
      assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable", file);
      assert.match(response.headers.get("content-type") ?? "", file.endsWith(".js") ? /javascript/ : /css/, file);
      await response.arrayBuffer();
    }
    const worker = await get("/sw.js");
    assert.equal(worker.status, 200);
    assert.equal(worker.headers.get("cache-control"), "no-cache");
    assert.match(worker.headers.get("content-type") ?? "", /javascript/);
    await worker.arrayBuffer();
  });

  test("answers 404 to anything else, and to other methods", async () => {
    for (const path of ["/app/nope.js", "/app/../wrangler.jsonc", "/index.html", "/members/x", "/settings/other", "/nope"]) {
      assert.equal((await get(path)).status, 404, path);
    }
    assert.equal((await fixture.network.fetch("/", { method: "POST", headers: { "user-agent": MAC } })).status, 404);
  });
});

describe("the web app's address, on a phone", () => {
  test("points to the iPhone app instead", async () => {
    const response = await get("/", IPHONE);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-security-policy") ?? "", /^default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-/);
    const page = await response.text();
    assert.ok(page.includes(`href="fatline://open?network=${encodeURIComponent(fixture.network.host)}"`), page);
    assert.ok(page.includes("https://testflight.apple.com/join/"), page);
    assert.ok(!page.includes("/app/"));
  });

  test("keeps a post's link and an invite's link as they were", async () => {
    assert.match(await (await get(`/p/${HASH}`, IPHONE)).text(), /This post is in a private Fatline network/);
    const invite = await get("/i/some-code", IPHONE);
    assert.ok(!(await invite.text()).includes("/app/index-"));
  });
});

describe("the recovery phrase", () => {
  test("has no route here: a browser signs in by a phone's approval alone", async () => {
    // POST /fid told a phrase sign-in its account, until the phrase left the web (November 25, 2026).
    const asked = await fixture.network.fetch("/api/v1/fid", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ custody: "0x" + "ab".repeat(20) }) });
    assert.equal(asked.status, 404);
    const script = (await (await get("/")).text()).match(/\/app\/index-[A-Za-z0-9_-]+\.js/)![0];
    const code = await (await get(script)).text();
    assert.ok(!/phrase-[A-Za-z0-9_-]+\.js/.test(code), "the app has no phrase step to load");
  });
});

describe("a network without WEB=on", () => {
  test("serves no app, even with its files there", async () => {
    for (const path of ["/", "/members", "/settings", "/sw.js", "/app/index.js"]) assert.equal((await get(path, MAC, off.network)).status, 404, path);
    assert.equal((await get("/", IPHONE, off.network)).status, 404);
    assert.match(await (await get(`/p/${HASH}`, MAC, off.network)).text(), /This post is in a private Fatline network/);
  });
});
