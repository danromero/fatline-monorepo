import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { NetworkClient } from "../client/client.ts";
import { Ed25519Key } from "../client/keys.ts";
import type { Identity } from "../client/keys.ts";
import { startNetwork, testConfig } from "../client/local.ts";
import type { TestNetwork } from "../client/local.ts";
import { toHex } from "../src/protocol/protobuf.ts";
import { MIGRATIONS } from "../src/server/migrations.ts";

/**
 * A network's database as a deploy from before Farcaster came out left it (design/relaunch-plan.md,
 * A6): every migration up to the first that came with it, and rows laid in by hand, which no route can
 * make any more. Then the Worker of today on it, which applies the rest on its first request.
 */

/** The first migration of the server without Farcaster: recording the admin ADMIN_FID named. */
export const FIRST_A6 = MIGRATIONS.findIndex((migration) => migration.some((sql) => sql.includes("SELECT 'admin_fid'")));

const sql = (value: string | number | null) => (value === null ? "NULL" : typeof value === "number" ? String(value) : `'${value.replaceAll("'", "''")}'`);

/** A member as an older deploy kept them, with a device and a network key it took, signed in from nothing yet. */
export interface OldMember {
  fid: number;
  username: string | null;
  device: Ed25519Key;
  networkKey: Ed25519Key;
  /** The custody address that approved the device, when it came with Farcaster. */
  custody: string;
  /** What that address signed, which builds 40 and 41 send with every join from the device. */
  approval: { issuedAt: number; signature: string };
  /** The rows that make them. */
  rows: string[];
  /** A client for their device on `network`, as their phone was. */
  client(network: TestNetwork): NetworkClient;
}

/**
 * A member as an older deploy made them: a Farcaster account by default, whose device a custody
 * address approved, or one the network kept (`identity: "network"`, `how` "invite").
 */
export function oldMember(fid: number, username: string | null, options: { role?: string; joined?: number; identity?: "farcaster" | "network"; farcasterMedia?: string } = {}): OldMember {
  const device = Ed25519Key.random();
  const networkKey = Ed25519Key.random();
  const farcaster = (options.identity ?? "farcaster") === "farcaster";
  const custody = farcaster ? "0x" + fid.toString(16).padStart(40, "c") : "";
  const approval = farcaster ? { issuedAt: 1_790_000_000, signature: "0x" + "1b".repeat(65) } : { issuedAt: 1_790_000_000, signature: "0x" + "2c".repeat(64) };
  const joined = options.joined ?? fid;
  const rows = [
    `INSERT INTO members (fid, identity, username, role, custody, joined, checked, farcaster_media) VALUES (${fid}, ${sql(options.identity ?? "farcaster")}, ${sql(username)},
      ${sql(options.role ?? "member")}, ${sql(custody)}, ${joined}, ${joined}, ${sql(options.farcasterMedia ?? null)})`,
    `INSERT INTO device_keys (key, fid, custody, issued_at, signature, added, how) VALUES (${sql(toHex(device.publicKey))}, ${fid}, ${sql(custody)},
      ${approval.issuedAt}, ${sql(approval.signature)}, ${joined}, ${sql(farcaster ? "custody" : "invite")})`,
    // The approval's signature isn't checked again once a key is in; a sign-in checks its own.
    `INSERT INTO network_keys (key, fid, device_key, issued, signature, added) VALUES (${sql(toHex(networkKey.publicKey))}, ${fid}, ${sql(toHex(device.publicKey))},
      ${joined}, ${sql("0x" + "3d".repeat(64))}, ${joined})`,
  ];
  return {
    fid, username, device, networkKey, custody, approval, rows,
    client(network) {
      const identity: Identity = { fid, custody, device, approval };
      return new NetworkClient(identity, { host: network.host, networkKey, approval: { issued: joined, signature: "0x" + "3d".repeat(64) } });
    },
  };
}

/** A picture an older deploy copied in from Farcaster, for `farcasterMedia`. */
export const copiedPicture = (id: string, fid: number) =>
  `INSERT INTO media (id, fid, kind, type, width, height, bytes, created, attached) VALUES (${sql(id)}, ${fid}, 'avatar', 'image/png', 64, 64, 100, 1, 1)`;

/** A local network on a database laid down as an older deploy left it, with `rows` in it. */
export async function seededNetwork(rows: string[], options: { vars?: Record<string, string> } = {}): Promise<TestNetwork> {
  const folder = mkdtempSync(join(tmpdir(), "fatline-seeded-"));
  const proxy = await getPlatformProxy<{ DB: { prepare(text: string): unknown; batch(statements: unknown[]): Promise<unknown> } }>({
    configPath: testConfig(), persist: { path: join(folder, "v3") },
  });
  const db = proxy.env.DB;
  const statements = [
    ...MIGRATIONS.slice(0, FIRST_A6).flat(),
    "CREATE TABLE schema_version (version INTEGER NOT NULL)",
    `INSERT INTO schema_version (version) VALUES (${FIRST_A6})`,
    ...rows,
  ];
  await db.batch(statements.map((text) => db.prepare(text)));
  await proxy.dispose();
  return startNetwork({ persistTo: folder, vars: options.vars });
}
