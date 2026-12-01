import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { formerHosts } from "../src/server/env.ts";
import type { Env } from "../src/server/env.ts";
import { ownPostHash } from "../src/server/links.ts";
import { movedAnswer } from "../src/server/moved.ts";

/** FORMER_HOSTS: what an address the network had before it moved still answers. Nothing here reads a database. */

const NOW = "demo.example.com";
const BEFORE = "stories.example.com";
const env = { NETWORK_HOST: NOW, FORMER_HOSTS: ` ${BEFORE} , https://Older.Example.com ` } as Env;
const HASH = `0x${"ab".repeat(20)}`;

describe("FORMER_HOSTS", () => {
  test("is a list of hosts, lowercase, once each", () => {
    assert.deepEqual(formerHosts(env), [BEFORE, "older.example.com"]);
    assert.deepEqual(formerHosts({ NETWORK_HOST: NOW, FORMER_HOSTS: `${BEFORE},${BEFORE}, ,` } as Env), [BEFORE]);
  });

  test("leaves out the network's own host and anything that isn't one", () => {
    assert.deepEqual(formerHosts({ NETWORK_HOST: NOW, FORMER_HOSTS: `${NOW}, ${NOW.toUpperCase()}, http://plain.example.com, a b, ${BEFORE}/path` } as Env), []);
  });

  test("counts for nothing without NETWORK_HOST", () => {
    assert.deepEqual(formerHosts({ FORMER_HOSTS: BEFORE } as Env), []);
    assert.deepEqual(formerHosts({ NETWORK_HOST: NOW } as Env), []);
    assert.equal(movedAnswer({ FORMER_HOSTS: BEFORE } as Env, new Request(`https://${BEFORE}/`)), null);
  });
});

describe("a request to a former host", () => {
  test("for a page goes to the same path on the new host", () => {
    for (const path of ["/", `/p/${HASH}`, "/i/CODE", "/activity?x=1&y=2", "/media/abc/display?e=1&s=2", "/admin/log", "/nothing-here"]) {
      for (const method of ["GET", "HEAD"]) {
        const response = movedAnswer(env, new Request(`https://${BEFORE}${path}`, { method }))!;
        assert.equal(response.status, 308, path);
        assert.equal(response.headers.get("location"), `https://${NOW}${path}`, path);
      }
    }
  });

  test("in any case, on any former host, on any port, with or without a dot at its end", () => {
    for (const address of ["OLDER.example.com", `${BEFORE}:8443`, `${BEFORE}.`, `${BEFORE}.:8443`]) {
      assert.equal(movedAnswer(env, new Request(`https://${address}/`))!.headers.get("location"), `https://${NOW}/`, address);
    }
  });

  test("goes to NETWORK_HOST's host, however it was written", () => {
    const loose = { NETWORK_HOST: ` https://${NOW.toUpperCase()} `, FORMER_HOSTS: BEFORE } as Env;
    assert.equal(movedAnswer(loose, new Request(`https://${BEFORE}/p/${HASH}`))!.headers.get("location"), `https://${NOW}/p/${HASH}`);
  });

  const MESSAGE = `This network moved to ${NOW}. Add it there in Fatline.`;

  test("for the API with no session says where the network went", async () => {
    for (const [method, path] of [["GET", "/api/v1/"], ["GET", "/api/v1/network"], ["POST", "/api/v1/join"], ["POST", "/api/v1/link"], ["GET", "/api"]] as const) {
      const response = movedAnswer(env, new Request(`https://${BEFORE}${path}`, { method }))!;
      assert.equal(response.status, 410, path);
      assert.deepEqual(await response.json(), { message: MESSAGE, code: "moved", host: NOW });
    }
  });

  test("for the API from a signed-in app is a 401, so the app signs in again", async () => {
    for (const [method, path] of [["GET", "/api/v1/feed"], ["POST", "/api/v1/messages"], ["POST", "/api/v1/leave"], ["DELETE", "/api/v1/session"]] as const) {
      const response = movedAnswer(env, new Request(`https://${BEFORE}${path}`, { method, headers: { authorization: `Bearer ${"a".repeat(43)}` } }))!;
      assert.equal(response.status, 401, path);
      assert.deepEqual(await response.json(), { message: MESSAGE, code: "moved", host: NOW });
    }
  });

  test("for signing in is a 403 as refused, which apps show as a network they can remove", async () => {
    for (const headers of [{}, { authorization: `Bearer ${"a".repeat(43)}` }] as Record<string, string>[]) {
      const response = movedAnswer(env, new Request(`https://${BEFORE}/api/v1/session`, { method: "POST", headers }))!;
      assert.equal(response.status, 403);
      assert.deepEqual(await response.json(), { message: MESSAGE, code: "moved", status: "refused", host: NOW });
    }
  });

  test("that writes outside the API isn't sent on", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      assert.equal(movedAnswer(env, new Request(`https://${BEFORE}/admin/settings`, { method }))!.status, 410, method);
    }
  });

  test("for the web app's worker gets one that removes itself", async () => {
    const response = movedAnswer(env, new Request(`https://${BEFORE}/sw.js`))!;
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type")!, /^text\/javascript/);
    const script = await response.text();
    assert.match(script, /registration\.unregister\(\)/);
    assert.match(script, /caches\.delete/);
  });

  test("for Apple's file is a 404, and for nothing else under /.well-known", () => {
    assert.equal(movedAnswer(env, new Request(`https://${BEFORE}/.well-known/apple-app-site-association`))!.status, 404);
    assert.equal(movedAnswer(env, new Request(`https://${BEFORE}/.well-known/security.txt`))!.status, 308);
  });
});

describe("a request to anywhere else", () => {
  test("is left alone", () => {
    for (const host of [NOW, `${NOW}:8443`, "localhost:8787", "127.0.0.1:8787", `not-${BEFORE}`, `${BEFORE}.evil.example`, `evil.${BEFORE}`]) {
      assert.equal(movedAnswer(env, new Request(`https://${host}/api/v1/`)), null, host);
    }
    assert.equal(movedAnswer({ NETWORK_HOST: NOW } as Env, new Request(`https://${BEFORE}/`)), null);
  });

  test("the network's own address is never a former one, even as the old name on another port", () => {
    const ported = { NETWORK_HOST: `${BEFORE}:8443`, FORMER_HOSTS: BEFORE } as Env;
    assert.equal(movedAnswer(ported, new Request(`https://${BEFORE}:8443/api/v1/`)), null);
    assert.equal(movedAnswer(ported, new Request(`https://${BEFORE}/`))!.headers.get("location"), `https://${BEFORE}:8443/`);
    assert.equal(movedAnswer(ported, new Request(`https://${BEFORE}:9443/api/v1/`))!.status, 410);
  });
});

describe("a link to a post", () => {
  test("is the network's own on its host or one it had before", () => {
    const hosts = [NOW, ...formerHosts(env)];
    assert.equal(ownPostHash(`https://${NOW}/p/${HASH}`, hosts), HASH);
    assert.equal(ownPostHash(`https://${BEFORE}/p/${HASH.toUpperCase().replace("0X", "0x")}`, hosts), HASH);
    assert.equal(ownPostHash(`https://STORIES.example.com/p/${HASH}`, hosts), HASH);
    assert.equal(ownPostHash(`https://elsewhere.example.com/p/${HASH}`, hosts), null);
    assert.equal(ownPostHash(`https://${BEFORE}/p/${HASH}`, [NOW]), null);
    assert.equal(ownPostHash(`http://${BEFORE}/p/${HASH}`, hosts), null);
  });
});
