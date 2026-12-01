import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import { OPEN_SCRIPT } from "../src/server/links.ts";
import { useCabin } from "./fixtures.ts";

/** Pages outside the API, and old Mac builds. Against the real Worker on a local D1, with a network of this file's own. */

const fixture = useCabin();

describe("the secret invite page", () => {
  test("went with join requests: its path is a 404, and so are its fonts there", async () => {
    for (const file of ["invite", "Inter-Regular.woff2"]) assert.equal((await fixture.network.fetch(`/a-long-secret-invite-path-0123/${file}`)).status, 404, file);
  });
});

describe("old Mac builds", () => {
  const ask = (headers: Record<string, string>) => fixture.network.fetch("/api/v1/", { headers });

  test("are asked to update once the network sets a minimum", async () => {
    for (const version of ["0.3.90", "0.3.10", "0.2"]) {
      const response = await ask({ "fatline-app": `mac/${version}` });
      assert.equal(response.status, 426, version);
      assert.match(((await response.json()) as { message: string }).message, /^Update Fatline to keep using .+\. Get it at fatline\.tech\.$/);
    }
    for (const version of ["0.3.91", "0.4.0", "1.0"]) assert.equal((await ask({ "fatline-app": `mac/${version}` })).status, 200, version);
  });

  test("count as too old when only their user agent says Fatline", async () => {
    assert.equal((await ask({ "user-agent": "Fatline/6 CFNetwork/3826.400.110 Darwin/27.0.0" })).status, 426);
    assert.equal((await ask({ "user-agent": "Fatline/6 CFNetwork/3826.400.110 Darwin/27.0.0", "fatline-app": "iphone/0.1.1" })).status, 200);
    assert.equal((await ask({})).status, 200, "other clients aren't turned away");
  });
});

describe("links to posts", () => {
  test("a post's page shows nothing from the post", async () => {
    const hash = "0x" + "ab".repeat(20);
    const response = await fixture.network.fetch(`/p/${hash}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Open in Fatline/);
    assert.ok(html.includes(`id="open" href="fatline://open?network=${encodeURIComponent(fixture.network.host)}&amp;post=${hash}"`));
    assert.equal((await fixture.network.fetch("/m/anything")).status, 404);
  });

  test("tries the app once as it loads, with a script its CSP allows by hash", async () => {
    const scriptOf = async (hash: string) => {
      const response = await fixture.network.fetch(`/p/${hash}`);
      const scripts = [...(await response.text()).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((found) => found[1]!);
      assert.equal(scripts.length, 1);
      return { script: scripts[0]!, csp: response.headers.get("content-security-policy") ?? "" };
    };
    const { script, csp } = await scriptOf("0x" + "ab".repeat(20));
    assert.equal(script, OPEN_SCRIPT);
    // The hash of the text as the browser reads it, between the tags.
    const hash = createHash("sha256").update(script).digest("base64");
    assert.equal(csp, `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; frame-ancestors 'none'`);
    // Nothing from the address is in the script, so one hash covers every post's page.
    assert.deepEqual(await scriptOf("0x" + "cd".repeat(20)), { script, csp });
  });

  test("Apple's association file is missing without APPLE_APP_ID", async () => {
    const response = await fixture.network.fetch("/.well-known/apple-app-site-association", { redirect: "manual" });
    assert.equal(response.status, 404);
  });
});
