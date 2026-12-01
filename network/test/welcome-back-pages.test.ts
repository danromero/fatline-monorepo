import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { describe, test } from "node:test";
import { NetworkClient } from "../client/client.ts";
import { hashOfScript } from "../src/server/http.ts";
import { BACK_SCRIPT } from "../src/server/links.ts";
import { alice, bob, rejects, useCabin } from "./fixtures.ts";

/** A welcome-back link outside the API: the page it opens, where it sends the code, and the admin pages' button that makes one. */

const fixture = useCabin();
const { as } = fixture;
const host = () => fixture.network.host;
/** A network that serves the web app too, as 37 Club and the demo network do. */
const web = useCabin({ WEB: "on" });

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1";
/** An iPad's Safari, which says it's a Mac: only its touch screen tells. */
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const CODE = "a".repeat(21) + "-_" + "Z".repeat(20);

/**
 * The page's script, run as a browser would with `#<hash>` in the address: where it went, what it
 * replaced the address with, and what's left on the page.
 */
function openBack(hash: string, agent: string, options: { touch?: number; web?: boolean } = {}) {
  const went: string[] = [];
  const replaced: string[] = [];
  const element = (href: string, attribute: string) => ({ href, removed: false, remove() { this.removed = true; }, getAttribute: () => attribute });
  const open = element("fatline://open?network=pine.example", "fatline://open?network=pine.example");
  const link = options.web === false ? null : element("https://pine.example/welcome-back", "/welcome-back");
  const line = { textContent: "This link signs you back in to a private Fatline network." };
  const location = { hash: hash ? `#${hash}` : "", replace: (to: string) => void replaced.push(to), set href(to: string) { went.push(to); } };
  const elements: Record<string, unknown> = { open, web: link, line };
  runInNewContext(BACK_SCRIPT, { location, navigator: { userAgent: agent, maxTouchPoints: options.touch ?? 0 }, document: { getElementById: (id: string) => elements[id] ?? null } });
  return { went, replaced, open, web: link, line: line.textContent };
}

describe("a welcome-back link's page", () => {
  test("is one page for every link, which never sees a code, and sends its address to nobody", async () => {
    const response = await fixture.network.fetch("/b");
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /fatline:\/\/open\?network=localhost%3A\d+"/);
    assert.ok(html.includes(BACK_SCRIPT));
    assert.ok(!html.includes(`id="web"`), "no web app here, so nothing to send the code on to");
    assert.ok(response.headers.get("content-security-policy")!.includes(`script-src 'sha256-${await hashOfScript(BACK_SCRIPT)}'`));
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal((await fixture.network.fetch("/b/anything")).status, 404);
    assert.equal((await fixture.network.fetch("/b", { method: "POST" })).status, 404);
  });

  test("offers the web app where the network serves it, on every device alike", async () => {
    for (const agent of [MAC, IPHONE]) {
      const response = await web.network.fetch("/b", { headers: { "user-agent": agent } });
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.ok(html.includes(`<a id="web" class="quiet" href="/welcome-back">Continue on the Web</a>`), agent);
      assert.ok(html.includes(BACK_SCRIPT), agent);
    }
  });

  test("on a computer or anything but an iPhone or iPad, sends the code on to the web app, after the #, in place of this page", () => {
    for (const agent of [MAC, ANDROID]) {
      const opened = openBack(CODE, agent);
      assert.deepEqual(opened.replaced, [`/welcome-back#${CODE}`], agent);
      assert.deepEqual(opened.went, [], `${agent}: not to the Mac app, which a network that left Farcaster turns away`);
    }
  });

  test("on an iPhone or iPad, hands the code to the app, with the web app a tap away", () => {
    for (const [agent, touch] of [[IPHONE, 5], [IPAD, 5]] as const) {
      const opened = openBack(CODE, agent, { touch });
      assert.deepEqual(opened.went, [`fatline://open?network=pine.example&back=${CODE}`], agent);
      assert.deepEqual(opened.replaced, [], agent);
      assert.equal(opened.web!.href, `https://pine.example/welcome-back#${CODE}`, agent);
    }
  });

  test("hands the code to the app as before where there's no web app", () => {
    assert.deepEqual(openBack(CODE, MAC, { web: false }).went, [`fatline://open?network=pine.example&back=${CODE}`]);
  });

  test("says when the link is incomplete, and goes nowhere", () => {
    for (const hash of ["", "short", CODE + "x", CODE.slice(1) + "!"]) {
      const opened = openBack(hash, MAC);
      assert.deepEqual([opened.went, opened.replaced], [[], []], hash);
      assert.ok(opened.open.removed && opened.web!.removed, hash);
      assert.equal(opened.line, "This link isn't complete. Ask whoever sent it for a new one.", hash);
    }
  });
});

describe("where the page sends the code", () => {
  test("is the web app's document, on a computer and on a phone, which reads the code after the #", async () => {
    for (const agent of [MAC, IPHONE]) {
      const response = await web.network.fetch("/welcome-back", { headers: { "user-agent": agent } });
      assert.equal(response.status, 200, agent);
      assert.equal(response.headers.get("referrer-policy"), "no-referrer", agent);
      assert.match(response.headers.get("content-security-policy") ?? "", /^default-src 'none'; script-src 'self';/, agent);
      assert.match(await response.text(), /<script type="module" crossorigin src="\/app\/index-[A-Za-z0-9_-]+\.js"><\/script>/, agent);
    }
    assert.equal((await web.network.fetch("/welcome-back", { method: "POST", headers: { "user-agent": MAC } })).status, 404);
  });

  test("is nothing without the web app", async () => {
    assert.equal((await fixture.network.fetch("/welcome-back", { headers: { "user-agent": MAC } })).status, 404);
  });
});

describe("the admin pages", () => {
  let cookie = "";
  let csrf = "";
  let ada: NetworkClient;
  const page = async (path: string) => {
    const response = await fixture.network.fetch(path, { headers: { cookie }, redirect: "manual" });
    const html = await response.text();
    csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? csrf;
    return html;
  };
  const submit = (path: string, fields: Record<string, string> = {}) => fixture.network.fetch(path, {
    method: "POST", redirect: "manual",
    headers: { cookie, origin: `http://${host()}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf, ...fields }).toString(),
  });

  test("offer a welcome-back link for every member", async () => {
    ada = await NetworkClient.openAccount(host(), { invite: (await as(alice).createInvite({})).code, username: "ada" });
    assert.equal(await ada.signIn(), "approved");
    const link = new URL(await as(alice).adminLink());
    cookie = ((await fixture.network.fetch(link.pathname + link.search, { redirect: "manual" })).headers.get("set-cookie") ?? "").split(";")[0]!;
    const html = await page("/admin/members");
    assert.ok(html.includes(`action="/admin/members/${ada.fid}/welcome-back"`));
    assert.ok(html.includes(`action="/admin/members/${bob.fid}/welcome-back"`));
    assert.match(html, /they&#39;ll need a welcome-back link from you|they'll need a welcome-back link from you/);
  });

  test("show the link once, on the page the button answers with, and it lets a new device in", async () => {
    const response = await submit(`/admin/members/${ada.fid}/welcome-back`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const html = await response.text();
    const code = new RegExp(`http://${host().replace(".", "\\.")}/b#([A-Za-z0-9_-]{43})`).exec(html)?.[1];
    assert.ok(code, "the link is on the page");
    assert.match(html, /Good once/);
    assert.match(html, /<li>It opens Fatline on an iPhone\.<\/li>/, "no web app here");
    assert.ok(!(await page("/admin/members")).includes(code!), "and nowhere after");
    const phone = await NetworkClient.openWelcomeBack(host(), code!);
    assert.equal(phone.fid, ada.fid);
    assert.equal(await phone.signIn(), "approved");
    assert.ok((await ada.feed()).posts, "the device they had stays signed in");
  });

  test("can sign their devices out as they make one", async () => {
    const response = await submit(`/admin/members/${ada.fid}/welcome-back`, { signOut: "1" });
    const html = await response.text();
    const code = /\/b#([A-Za-z0-9_-]{43})/.exec(html)?.[1];
    assert.match(html, /devices are signed out/);
    await rejects(ada.feed(), 401);
    const phone = await NetworkClient.openWelcomeBack(host(), code!);
    assert.equal(await phone.signIn(), "approved");
  });

  test("refuse one for someone who isn't a member, and without the form's token", async () => {
    const refused = await submit("/admin/members/999/welcome-back");
    assert.equal(refused.status, 303);
    assert.match(refused.headers.get("location") ?? "", /\/admin\/members\?error=no-member$/);
    const forged = await fixture.network.fetch(`/admin/members/${ada.fid}/welcome-back`, {
      method: "POST", redirect: "manual", headers: { cookie, origin: `http://${host()}`, "content-type": "application/x-www-form-urlencoded" }, body: "csrf=nope",
    });
    assert.equal(forged.status, 403);
  });
});
