import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { newPerson } from "../client/local.ts";
import { networkOrigin } from "../src/protocol/approvals.ts";
import { lifetime } from "../src/server/lifetime.ts";
import { alice, bob, now, rejects, useCabin } from "./fixtures.ts";

/**
 * Invite links: made with a name only the admin sees, the page at `/i/<code>`, and who used one.
 * design/network-invites-plan.md. Invites locked to a Farcaster account went with Farcaster. Against
 * the real Worker on a local D1, with a network of this file's own.
 */

const fixture = useCabin();
const { as } = fixture;

const jordan = newPerson("jordan");
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15";

const page = async (code: string, agent = IPHONE) => {
  const response = await fixture.network.fetch(`/i/${code}`, { headers: { "user-agent": agent } });
  return { response, html: await response.text() };
};
const invite = async (code: string) => (await as(alice).invites()).find((row) => row.code === code)!;

describe("making an invite", () => {
  test("never for one account: an invite is for whoever has it", async () => {
    const response = await fixture.network.fetch("/api/v1/admin/invites", {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${as(alice).membership.token}` }, body: JSON.stringify({ for: "@sam" }),
    });
    assert.equal(response.status, 400);
    assert.match(((await response.json()) as { message: string }).message, /whoever has it/);
  });

  test("for a name, which only the admin sees, and anyone can use", async () => {
    const made = await as(alice).createInvite({ note: "  Jordan  " });
    assert.deepEqual([made.note, made.forFid], ["Jordan", null]);
    await rejects(as(alice).createInvite({ note: "x".repeat(41) }), 400, /at most 40/);
  });

  test("only by the admin", async () => {
    await rejects(as(bob).createInvite({ note: "A friend" }), 403);
  });
});

describe("the invite's page", () => {
  test("shows the network and how to get in, and spends nothing", async () => {
    const made = await as(alice).createInvite({ note: "Sam", expires: now() + 7 * 86400 });
    const { response, html } = await page(made.code);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("x-robots-tag"), "noindex");
    assert.match(response.headers.get("content-security-policy") ?? "", /script-src 'sha256-[A-Za-z0-9+/=]+'/);
    assert.match(html, /<h1>Cabin<\/h1>/);
    assert.match(html, /alice invited you to a private network on Fatline\./);
    assert.doesNotMatch(html, /Sam/, "the note is the admin's own");
    assert.match(html, /Get Fatline, then come back to this page\./);
    assert.match(html, /<meta property="og:title" content="Join Cabin on Fatline">/);
    assert.match(html, /Download for iOS <span>TestFlight<\/span>/);
    assert.ok(html.includes(`class="button download" href=`), "the phone's Download copies");
    assert.ok(html.includes(`data-copy="${networkOrigin(fixture.network.host)}/i/${made.code}"`), "it copies the invite's link");
    assert.match(html, /Download also copies your invite link\./);
    assert.ok(html.includes(`href="fatline://join?network=${encodeURIComponent(fixture.network.host)}&amp;invite=${made.code}"`));
    assert.ok(html.includes(`data-copy="${made.code}@${fixture.network.host}"`));
    assert.match(html, /This invite works once, until /);
    assert.equal((await fixture.network.fetch(`/i/${made.code}`, { method: "HEAD" })).status, 200);
    const after = await invite(made.code);
    assert.deepEqual([after.used, after.usesLeft], [0, 1], "loading the page spent nothing");
  });

  test("leads with the Mac download on a Mac", async () => {
    const made = await as(alice).createInvite({ note: "Mac friend" });
    const { html } = await page(made.code, MAC);
    assert.match(html, /Download for macOS<\/a>/);
    assert.doesNotMatch(html, /class="button download"/, "a Mac's Download copies nothing");
    assert.match(html, /alice invited you to a private network on Fatline\./);
    assert.match(html, /<p class="footnote">This invite works once\.<\/p>/, "one use and no expiry");
  });

  test("says nothing of the network for a code that isn't good", async () => {
    for (const code of ["NOPE-NOPE-1", "%E0%A4", "a".repeat(129)]) {
      const { response, html } = await page(code);
      assert.equal(response.status, 404, code);
      assert.match(html, /This invite isn’t valid/);
      assert.doesNotMatch(html, /Cabin|alice/);
    }
    const revoked = await as(alice).createInvite();
    await as(alice).revokeInvite(revoked.code);
    assert.match((await page(revoked.code)).html, /This invite isn’t valid/);
  });

  test("serves its fonts", async () => {
    const font = await fixture.network.fetch("/i/fonts/Inter-SemiBold.woff2");
    assert.equal(font.status, 200);
    assert.equal(font.headers.get("content-type"), "font/woff2");
    assert.equal((await fixture.network.fetch("/i/fonts/nothing.woff2")).status, 404);
  });

  test("words what's left of an invite", () => {
    const december = Date.UTC(2026, 11, 1, 12) / 1000;
    assert.equal(lifetime(1, december), "This invite works once, until December 1.");
    assert.equal(lifetime(1, null), "This invite works once.");
    assert.equal(lifetime(3, december), "This invite works 3 more times, until December 1.");
    assert.equal(lifetime(null, december), "This invite works until December 1.");
    assert.equal(lifetime(null, null), "");
  });
});

describe("who used an invite", () => {
  test("a name-only invite lets anyone in, and says who used it, and its page says it was used", async () => {
    const made = await as(alice).createInvite({ note: "Jordan" });
    assert.equal(await fixture.joined(jordan, made.code), "approved");
    const used = await invite(made.code);
    assert.deepEqual([used.used, used.usesLeft, used.usedBy, used.usedByUsername], [1, 0, jordan.fid, "jordan"]);

    const { response, html } = await page(made.code);
    assert.equal(response.status, 404);
    assert.match(html, /This invite was used/);
    const answer = await fixture.network.fetch(`/api/v1/invites/${made.code}`);
    assert.deepEqual([answer.status, ((await answer.json()) as { code: string }).code], [404, "invite-used"]);
    assert.doesNotMatch(html, /Cabin|alice|jordan/);
  });
});
