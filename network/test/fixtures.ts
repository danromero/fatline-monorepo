import assert from "node:assert/strict";
import { after, before } from "node:test";
import { NetworkClient, NetworkError } from "../client/client.ts";
import type { Post } from "../src/protocol/api.ts";
import { Protobuf } from "../src/protocol/protobuf.ts";
import type { SoftPasskey } from "../client/passkey.ts";
import { newPerson, startNetwork } from "../client/local.ts";
import type { Person, TestNetwork } from "../client/local.ts";

/**
 * People and helpers for the server tests, and a network of its own for each test file, so no file
 * depends on what another did first. Files run side by side.
 */

export const alice = newPerson("alice"); // runs the network
export const bob = newPerson("bob");
export const carol = newPerson("carol");
export const dave = newPerson("dave"); // isn't a member in the Cabin
export const erin = newPerson("erin");
export const frank = newPerson("frank");

export const now = () => Math.floor(Date.now() / 1000);

export async function rejects(promise: Promise<unknown>, status: number, message?: RegExp) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof NetworkError, `expected a NetworkError, got ${error}`);
    assert.equal(error.status, status, error.message);
    if (message) assert.match(error.message, message);
    return true;
  });
}

/** Members' usernames, for mentions, the way an app would get them. */
export async function handles(client: NetworkClient) {
  return new Map((await client.members()).map((member) => [member.username, member.fid]));
}

export const findPost = (posts: Post[], hash: string) => posts.find((post) => post.hash === hash);

/** A post body, built by hand so tests can send what the client would refuse. */
export function castBody(text: string, extra: (body: Protobuf) => void = () => {}) {
  const body = new Protobuf();
  body.bytes(2, new Uint8Array());
  body.string(4, text);
  body.bytes(5, new Uint8Array());
  extra(body);
  return body.data;
}

/** A test file's own network, run by alice, and each person's latest device on it. */
export interface Fixture {
  network: TestNetwork;
  devices: Map<number, NetworkClient>;
  as(person: Person): NetworkClient;
  /**
   * Opens `person`'s account with `invite`, or with the admin code, which makes whoever comes first the
   * admin, on a new device that becomes their latest. Answers "approved", as joining does.
   */
  joined(person: Person, invite?: string): Promise<string>;
  /**
   * A new device for a member, let in with a passkey their latest device made, as a new phone is.
   * Joined, not signed in, and not their latest.
   */
  device(person: Person): Promise<NetworkClient>;
}

/**
 * Starts a network before the file's tests, runs `setup` on it, and stops it after. One hook does it
 * all: node runs a file's top-level hooks without waiting for each other.
 */
export function useNetwork(vars: Record<string, string> = {}, setup?: (fixture: Fixture) => Promise<void>): Fixture {
  const devices = new Map<number, NetworkClient>();
  const passkeys = new Map<number, SoftPasskey>();
  const fixture: Fixture = {
    network: undefined as unknown as TestNetwork,
    devices,
    as: (person) => devices.get(person.fid)!,
    async joined(person, invite) {
      const client = await fixture.network.open(person, invite);
      devices.set(person.fid, client);
      return "approved";
    },
    async device(person) {
      let passkey = passkeys.get(person.fid);
      if (!passkey) {
        const latest = devices.get(person.fid)!;
        if (!latest.membership.token) await latest.signIn();
        passkey = await latest.makePasskey();
        passkeys.set(person.fid, passkey);
      }
      return NetworkClient.signInWithPasskey(fixture.network.host, passkey);
    },
  };
  before(async () => {
    fixture.network = await startNetwork({ vars: { MINIMUM_MAC_VERSION: "0.3.91", ...vars } });
    await setup?.(fixture);
  });
  after(async () => {
    await fixture.network?.stop();
  });
  return fixture;
}

/**
 * A network named Cabin: alice runs it, and bob, carol, and erin opened accounts with an invite of
 * hers, in that order, and are signed in. dave isn't a member. Every other file starts from it.
 */
export function useCabin(vars: Record<string, string> = {}): Fixture {
  return useNetwork(vars, async (fixture) => {
    await fixture.joined(alice);
    await fixture.as(alice).signIn();
    await fixture.as(alice).updateSettings({ name: "Cabin" });
    const code = await fixture.as(alice).createInvite({ uses: null });
    for (const person of [bob, carol, erin]) {
      await fixture.joined(person, code.code);
      await fixture.as(person).signIn();
    }
  });
}
