import assert from "node:assert/strict";
import { test } from "node:test";
import type { Context } from "../src/server/env.ts";
import { mediaLinks, serve } from "../src/server/media.ts";

/** A resize the Images binding refuses is tried once, then the original serves for a while, in this data center. */

const ID = "AAAAAAAAAAAAAAAAAAAAAA";
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

test("a failed resize serves the original, and isn't tried again on the next load", async () => {
  const cached = new Map<string, Response>();
  (globalThis as { caches?: unknown }).caches = {
    default: {
      match: async (request: Request) => cached.get(request.url)?.clone(),
      put: async (request: Request, response: Response) => void cached.set(request.url, response),
    },
  };
  const reads: string[] = [];
  let tries = 0;
  const waits: Promise<unknown>[] = [];
  const context = {
    host: "cabin.example",
    now: Math.floor(Date.now() / 1000),
    waitUntil: (work: Promise<unknown>) => void waits.push(work),
    db: { prepare: () => ({ bind: () => ({ first: async () => ({ type: "image/png" }) }) }) },
    env: {
      MEDIA_SECRET: "test-secret",
      MEDIA: {
        get: async (key: string) => (reads.push(key), key === `${ID}/original` ? { body: new Response(PNG).body } : null),
        put: async () => assert.fail("nothing to keep"),
      },
      IMAGES: {
        input: () => {
          tries += 1;
          throw new Error("over the month's resizes");
        },
      },
    },
  } as unknown as Context;
  const link = (await mediaLinks(context)).link(ID, "thumb");
  const load = async () => {
    const response = await serve(context, new Request(link, { headers: { accept: "image/webp" } }), ID, "thumb");
    await Promise.all(waits);
    return response;
  };

  const first = await load();
  assert.equal(first.headers.get("content-type"), "image/png");
  assert.deepEqual(new Uint8Array(await first.arrayBuffer()), PNG);
  assert.equal(tries, 1);
  reads.length = 0;

  const second = await load();
  assert.equal(second.headers.get("content-type"), "image/png");
  assert.equal(tries, 1, "not tried again");
  assert.deepEqual(reads, [`${ID}/thumb.webp`, `${ID}/original`], "one read of the original, not two");
  delete (globalThis as { caches?: unknown }).caches;
});

test("a picture kept at the edge stops loading once it's deleted, as the cache in other data centers keeps it", async () => {
  const cached = new Map<string, Response>();
  (globalThis as { caches?: unknown }).caches = {
    default: {
      match: async (request: Request) => cached.get(request.url)?.clone(),
      put: async (request: Request, response: Response) => void cached.set(request.url, response),
    },
  };
  let row: { type: string } | null = { type: "image/png" };
  const reads: string[] = [];
  const waits: Promise<unknown>[] = [];
  const context = {
    host: "cabin.example",
    now: Math.floor(Date.now() / 1000),
    waitUntil: (work: Promise<unknown>) => void waits.push(work),
    db: { prepare: () => ({ bind: () => ({ first: async () => row }) }) },
    env: {
      MEDIA_SECRET: "test-secret",
      MEDIA: {
        get: async (key: string) => (reads.push(key), key === `${ID}/original` ? { body: new Response(PNG).body } : null),
        put: async () => assert.fail("nothing to keep"),
      },
    },
  } as unknown as Context;
  const link = (await mediaLinks(context)).link(ID, "thumb");
  const load = async () => {
    const response = await serve(context, new Request(link, { headers: { accept: "image/webp" } }), ID, "thumb");
    await Promise.all(waits);
    return response;
  };

  assert.deepEqual(new Uint8Array(await (await load()).arrayBuffer()), PNG);
  reads.length = 0;
  assert.deepEqual(new Uint8Array(await (await load()).arrayBuffer()), PNG);
  assert.deepEqual(reads, [], "kept at the edge, so R2 isn't read");

  row = null;
  await assert.rejects(load(), (error: { status?: number }) => error.status === 404);
  delete (globalThis as { caches?: unknown }).caches;
});
