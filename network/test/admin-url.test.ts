import assert from "node:assert/strict";
import { test } from "node:test";
import { adminURL } from "../src/server/env.ts";
import type { Env } from "../src/server/env.ts";

/** ADMIN_URL becomes a link in the admin's Settings on the web, so only an `https` address counts. */
test("ADMIN_URL counts only as an https address", () => {
  const set = (value?: string) => adminURL({ ADMIN_URL: value } as Env);
  assert.equal(set(" https://admin.example/n/cabin/admin "), "https://admin.example/n/cabin/admin");
  for (const not of [undefined, "", "http://admin.example/", "javascript:alert(1)", "admin.example"]) assert.equal(set(not), null, String(not));
});
