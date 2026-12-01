import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import type { TestNetwork } from "../client/local.ts";
import { oldMember, seededNetwork } from "./seeded.ts";

/**
 * Who runs a network once Farcaster is out (design/relaunch-plan.md, A6): `settings.admin_fid`, which
 * ADMIN_CODE's claim writes, and which migration 43 writes for a network an older deploy ran by
 * ADMIN_FID, from the member it stored as the admin. Nothing reads ADMIN_FID any more, so such a
 * network's owner stays the admin when it's deployed without it. On databases laid
 * down as the older deploy left them (seeded.ts), against the real Worker.
 */

const networks: TestNetwork[] = [];
after(async () => {
  for (const network of networks) await network.stop();
});

async function start(rows: string[], vars: Record<string, string> = {}) {
  const network = await seededNetwork(rows, { vars });
  networks.push(network);
  return network;
}

describe("a network an older deploy ran by ADMIN_FID", () => {
  test("keeps the member it stored as the admin, with no ADMIN_FID", async () => {
    const owner = oldMember(3, "dwr", { role: "admin", joined: 100 });
    const member = oldMember(5, "rae", { joined: 200 });
    const network = await start([...owner.rows, ...member.rows]);
    const phone = owner.client(network);
    assert.equal(await phone.signIn(), "approved");
    assert.equal((await phone.network()).you.role, "admin");
    assert.ok(Array.isArray(await phone.invites()), "the admin's routes answer");
    assert.ok((await phone.adminLink()).includes("/admin/login?token="), "and the admin pages let them in");
    const other = member.client(network);
    assert.equal(await other.signIn(), "approved");
    assert.equal((await other.network()).you.role, "member");
    await assert.rejects(other.invites(), /Only the admin/);
    assert.deepEqual((await other.members()).map((one) => [one.fid, one.role]), [[3, "admin"], [5, "member"]]);
  });

  test("whose ADMIN_FID moved to someone who joined as its admin: the newest stored admin", async () => {
    const first = oldMember(3, "dwr", { role: "admin", joined: 100 });
    const next = oldMember(9, "zed", { role: "admin", joined: 300 });
    const network = await start([...first.rows, ...next.rows]);
    const phone = next.client(network);
    assert.equal(await phone.signIn(), "approved");
    assert.equal((await phone.network()).you.role, "admin");
    const old = first.client(network);
    assert.equal(await old.signIn(), "approved");
    assert.equal((await old.network()).you.role, "member");
  });

  test("an ADMIN_FID still set changes nothing", async () => {
    const owner = oldMember(3, "dwr", { role: "admin", joined: 100 });
    const member = oldMember(5, "rae", { joined: 200 });
    const network = await start([...owner.rows, ...member.rows], { ADMIN_FID: "5" });
    const phone = member.client(network);
    assert.equal(await phone.signIn(), "approved");
    assert.equal((await phone.network()).you.role, "member");
  });
});

describe("a network claimed with ADMIN_CODE", () => {
  test("keeps the account that claimed it, whatever role another member's row says", async () => {
    const claimer = oldMember(1_000_000_000_000, "owner", { role: "admin", joined: 100, identity: "network" });
    const stray = oldMember(4, "old", { role: "admin", joined: 200 });
    const network = await start([...claimer.rows, ...stray.rows, "INSERT INTO settings (key, value) VALUES ('admin_fid', '1000000000000')"]);
    const phone = claimer.client(network);
    assert.equal(await phone.signIn(), "approved");
    assert.equal((await phone.network()).you.role, "admin");
    const other = stray.client(network);
    assert.equal(await other.signIn(), "approved");
    assert.equal((await other.network()).you.role, "member");
  });
});
