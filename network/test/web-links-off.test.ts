import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { alice, useCabin } from "./fixtures.ts";

/**
 * WEB=on with WEB_LINKS=off (docs/NETWORK.md, Browsers): the web app opens at the network's address,
 * and a post's link and an invite's link keep their own pages on a computer, as without it. 37 Club
 * runs this way, so turning the app on there changed nothing anyone is sent.
 */

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const HASH = "0x" + "ab".repeat(20);
const APP = /\/app\/index-[A-Za-z0-9_-]+\.js/;

const fixture = useCabin({ WEB: "on", WEB_LINKS: "off", APPLE_APP_ID: "ABCDE12345.org.example.fatline" });
const get = (path: string) => fixture.network.fetch(path, { headers: { "user-agent": MAC }, redirect: "manual" });

before(() => {
  assert.ok(existsSync(fileURLToPath(new URL("../web/dist/index.html", import.meta.url))), "Build the web app first: npm run build:web");
});

describe("WEB_LINKS=off", () => {
  test("opens the web app at the network's address and its own pages", async () => {
    for (const path of ["/", "/members", "/settings", `/activity/p/${HASH}`]) {
      const response = await get(path);
      assert.equal(response.status, 200, path);
      assert.match(await response.text(), APP, path);
    }
  });

  test("keeps an invite's link and a post's link on their own pages on a computer", async () => {
    const { code } = await fixture.as(alice).createInvite({ uses: 1 });
    const invite = await (await get(`/i/${code}`)).text();
    assert.doesNotMatch(invite, APP);
    assert.match(invite, /invited you/);
    const post = await (await get(`/p/${HASH}`)).text();
    assert.doesNotMatch(post, APP);
    assert.match(post, /This post is in a private Fatline network/);
  });

  test("still lets a browser sign in, and the app open its links", async () => {
    const association = await (await get("/.well-known/apple-app-site-association")).json() as { applinks: { details: { components: { "/": string }[] }[] } };
    assert.ok(association.applinks.details[0]!.components.some((component) => component["/"] === "/w/*"));
    const network = await fixture.as(alice).network() as unknown as { web?: boolean };
    assert.equal(network.web, true);
  });
});
