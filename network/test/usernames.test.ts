import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MAX_USERNAME, RESERVED_USERNAMES, usernameKey, usernameProblem } from "../src/protocol/usernames.ts";
import { alice, useCabin } from "./fixtures.ts";


/** Usernames for a network's own accounts: the rule on its own, then `GET /usernames/{name}` on a running network. */

describe("a username", () => {
  test("is kept lowercase, without spaces around it or an @ before it", () => {
    assert.equal(usernameKey("  @Ada "), "ada");
    assert.equal(usernameKey("ADA-1"), "ada-1");
  });

  test("is letters, digits and hyphens, 1 to 20, starting and ending with a letter or digit", () => {
    for (const name of ["a", "ada", "ada-lovelace", "7", "a-1-b", "x".repeat(MAX_USERNAME)]) assert.equal(usernameProblem(name), null, name);
    assert.equal(usernameProblem(""), "empty");
    assert.equal(usernameProblem("x".repeat(MAX_USERNAME + 1)), "too-long");
    for (const name of ["ada lovelace", "ada_l", "ada.l", "adá", "ada!", "a@b", "ada\n", "Ada", "😀"]) assert.equal(usernameProblem(name), "characters", name);
    for (const name of ["-ada", "ada-", "-"]) assert.equal(usernameProblem(name), "hyphen", name);
  });

  test("can't be a name that already means something", () => {
    assert.deepEqual([...RESERVED_USERNAMES].sort(), ["admin", "everyone", "fatline", "feedback"]);
    for (const name of RESERVED_USERNAMES) assert.equal(usernameProblem(name), "reserved", name);
    assert.equal(usernameProblem(usernameKey("@Feedback")), "reserved");
    assert.equal(usernameProblem("feedback-fan"), null);
  });
});

describe("GET /usernames/{name}", () => {
  const fixture = useCabin();
  const ask = (name: string, ticket?: string) =>
    fixture.network.fetch(`/api/v1/usernames/${encodeURIComponent(name)}${ticket === undefined ? "" : `?ticket=${encodeURIComponent(ticket)}`}`);
  const invite = async (code: string) => (await (await fixture.network.fetch(`/api/v1/invites/${code}`)).json()) as { accounts?: boolean; ticket?: string; name: string };
  let ticket: string;

  test("is asked with the ticket a good invite's answer carries", async () => {
    const code = (await fixture.as(alice).createInvite({})).code;
    const answer = await invite(code);
    assert.equal(answer.accounts, true);
    assert.equal(answer.name, "Cabin");
    ticket = answer.ticket!;
    assert.match(ticket, /^[A-Za-z0-9_-]{27}$/);
    assert.deepEqual(await (await ask("ada", ticket)).json(), { name: "ada", free: true });
    assert.deepEqual(await (await ask(" @Ada ", ticket)).json(), { name: "ada", free: true });
  });

  test("says a member's name is taken, whatever its case", async () => {
    for (const name of ["bob", "BOB", "@Bob"]) assert.deepEqual(await (await ask(name, ticket)).json(), { name: "bob", free: false, problem: "taken" });
  });

  test("says why a name can't be one, before asking who has it", async () => {
    assert.deepEqual(await (await ask("feedback", ticket)).json(), { name: "feedback", free: false, problem: "reserved" });
    assert.deepEqual(await (await ask("ada lovelace", ticket)).json(), { name: "ada lovelace", free: false, problem: "characters" });
    assert.deepEqual(await (await ask("x".repeat(21), ticket)).json(), { name: "x".repeat(21), free: false, problem: "too-long" });
    assert.deepEqual(await (await ask("-ada", ticket)).json(), { name: "-ada", free: false, problem: "hyphen" });
  });

  test("answers nobody without a ticket this network made, so a stranger can't learn who is here", async () => {
    assert.equal((await ask("bob")).status, 401);
    assert.equal((await ask("bob", "not a ticket")).status, 401);
    assert.equal((await ask("bob", "A".repeat(27))).status, 401);
    // A character in the middle: the last one carries two bits that aren't part of the ticket.
    const bent = ticket.slice(0, 12) + (ticket[12] === "A" ? "B" : "A") + ticket.slice(13);
    assert.equal((await ask("bob", bent)).status, 401);
  });

  test("gives no ticket for a dead invite", async () => {
    assert.equal((await fixture.network.fetch("/api/v1/invites/NO-SUCH-CODE")).status, 404);
  });
});
