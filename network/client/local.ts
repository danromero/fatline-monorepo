import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { unstable_dev } from "wrangler";
import { NetworkClient } from "./client.ts";

/**
 * Runs the real Worker under wrangler's local dev, with an in-memory D1, and stands in for the few
 * things on the internet it reads, so the tests and the demo need nothing outside this computer.
 * Members open their accounts with invites, as in the apps; the first, with the admin code, runs it.
 */

const folder = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

/** A 64 by 48 green PNG with a text chunk in it, which uploads should take out. */
export const TEST_PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAFHRFWHRDb21tZW50AHNlY3JldCBwbGFjZWgPqY0AAABlSURBVHic7c9RCQAgFMDA18IYtrB/JEP4cQiDBbjNOvvrhgsa0IIGtKABLWhACxrQgga0oAEtaEALGtCCBrSgAS1oQAsa0IIGtKABLWhACxrQgga0oAEtaEALGtCCBrSgAS147AJ5nZBbjcxYyAAAAABJRU5ErkJggg=="), (character) => character.charCodeAt(0));

/** The admin code local networks start with: whoever opens an account with it first runs the network. */
export const ADMIN_CODE = "local-admin-code-0123456789";

/** Someone with an account to open. `fid` is their member number, set once they open it. */
export interface Person {
  fid: number;
  username: string;
}

/** Someone who hasn't opened their account yet, by the username they'll ask for. */
export function newPerson(username: string): Person {
  return { fid: 0, username };
}

/**
 * Stands in for what a network reads from the internet: fatline.tech's updates list. It also serves a
 * web page, which a network must never read itself, and counts the times it's read.
 */
export class StandIn {
  /** How many times the network has read the test page, so tests can check it reads nothing for an app that does. */
  pageLoads = 0;
  /** What fatline.tech/updates.json lists, as the stand-in serves it at /test/updates.json. */
  updates: unknown = { updates: [] };
  /** Set to make the stand-in updates list answer 503, as if fatline.tech were down. */
  updatesDown = false;
  /** How many times the network has read the updates list, so tests can check it keeps a copy. */
  updatesReads = 0;
  private server = createServer((request, response) => this.answer(request, response));
  port = 0;

  async start() {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  stop() {
    this.server.closeAllConnections();
    return new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private answer(request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) {
    const url = new URL(request.url ?? "/", "http://stand-in");
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    // What's new in the Fatline apps, as fatline.tech/updates.json lists it.
    if (request.method === "GET" && url.pathname === "/test/updates.json") {
      this.updatesReads += 1;
      if (this.updatesDown) return send(503, { message: "down" });
      return send(200, this.updates);
    }
    if (request.method === "GET" && url.pathname === "/test/preview.png") {
      response.writeHead(200, { "content-type": "image/png", "content-length": String(TEST_PNG.length) });
      response.end(TEST_PNG);
      return;
    }
    if (request.method === "GET" && url.pathname === "/test/page.html") {
      this.pageLoads++;
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><html><head><title>Ignored title</title>
<meta property="og:title" content="The Cabin Kitchen menu">
<meta property="og:description" content="Breakfast from 7, dinner on Saturdays &amp; Sundays.">
<meta property="og:image" content="/test/preview.png"></head><body>Menu</body></html>`);
      return;
    }
    send(404, { error: "not found" });
  }

  /** Where this stand-in serves its test picture and page. */
  get origin() {
    return `http://127.0.0.1:${this.port}`;
  }
}

/** `wanted` if nothing is listening there, otherwise any free port. */
async function freePort(wanted = 0): Promise<number> {
  const server = createServer();
  const listening = await new Promise<boolean>((resolve) => {
    server.once("error", () => resolve(false));
    server.listen(wanted, "127.0.0.1", () => resolve(true));
  });
  if (!listening) return freePort(0);
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** A Worker running locally. */
export interface LocalNetwork {
  host: string;
  /**
   * Opens `person`'s account with `invite`, or with the admin code, on a new device, as the apps do, and
   * sets their member number. The device is joined, not signed in.
   */
  open(person: Person, invite?: string): Promise<NetworkClient>;
  /** Runs the hourly job as if it were `at` (Unix seconds). */
  runHourly(at: number): Promise<void>;
  fetch(path: string, init?: RequestInit): Promise<Response>;
  stop(): Promise<void>;
}

/** A local Worker, with what stands in for the internet. */
export interface TestNetwork extends LocalNetwork {
  outside: StandIn;
}

/**
 * The real wrangler.jsonc with its rate limits raised, because every test request comes from one
 * address, except those named in `limits`, a minute. With `bucket: false`, no R2 bucket, as a network
 * deployed before its account has R2. Written to a temporary folder so the real config stays as it is.
 */
export function testConfig(limits: Record<string, number> = {}, options: { bucket?: boolean } = {}) {
  const text = readFileSync(folder("wrangler.jsonc"), "utf8").replace(/^\s*\/\/.*$/gm, "");
  const config = JSON.parse(text);
  config.main = folder(config.main);
  // Tests never build: the web app is served only where it's already built (npm test builds it first).
  delete config.build;
  if (config.assets && existsSync(folder(config.assets.directory))) config.assets.directory = folder(config.assets.directory);
  else delete config.assets;
  for (const limit of config.ratelimits) limit.simple.limit = limits[limit.name] ?? 100_000;
  if (options.bucket === false) delete config.r2_buckets;
  const path = join(mkdtempSync(join(tmpdir(), "fatline-network-")), "wrangler.json");
  writeFileSync(path, JSON.stringify(config));
  return path;
}

async function launch(port: number, vars: Record<string, string>, stopAlso: () => Promise<void>, persistTo?: string): Promise<LocalNetwork> {
  const host = `localhost:${port}`;
  const worker = await unstable_dev(folder("src/server/index.ts"), {
    config: testConfig(),
    ip: "127.0.0.1",
    port,
    ...(persistTo ? { persistTo } : { persist: false }),
    logLevel: "error",
    vars: { ADMIN_CODE, NETWORK_HOST: host, ...vars },
    experimental: { disableExperimentalWarning: true, testScheduled: true },
  });
  return {
    host,
    async open(person, invite) {
      const client = await NetworkClient.openAccount(host, { invite: invite ?? ADMIN_CODE, username: person.username });
      person.fid = client.fid;
      return client;
    },
    async runHourly(at) {
      const response = await fetch(`http://${host}/cdn-cgi/local/scheduled?cron=${encodeURIComponent("0 * * * *")}&time=${at * 1000}`);
      if (!response.ok) throw new Error(`The hourly job answered ${response.status}: ${await response.text()}`);
    },
    fetch: (path, init) => fetch(`http://${host}${path}`, init),
    async stop() {
      await worker.stop();
      await stopAlso();
    },
  };
}

/**
 * A local network nobody has joined yet: open an account with the admin code to run it. With
 * `persistTo`, its database is kept in that folder, so a test can lay rows there first.
 */
export async function startNetwork(options: { port?: number; vars?: Record<string, string>; persistTo?: string } = {}): Promise<TestNetwork> {
  const outside = new StandIn();
  await outside.start();
  const network = await launch(await freePort(options.port), {
    UPDATES_URL: `${outside.origin}/test/updates.json`,
    ...options.vars,
  }, () => outside.stop(), options.persistTo);
  return { ...network, outside };
}
