import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { bob, rejects, useCabin } from "./fixtures.ts";

/** A network without LOBBY=on, as every network is unless it's deployed with it: no Lobby. */

const fixture = useCabin();
const { as } = fixture;

describe("the Lobby, on a network without it", () => {
  test("GET /network doesn't name it, and its routes answer 404", async () => {
    assert.equal((await as(bob).network()).lobby, undefined);
    assert.equal((await as(bob).network()).lobbyLive, undefined);
    await rejects(as(bob).lobby(), 404);
    await rejects(as(bob).say("hello"), 404);
    const token = as(bob).membership.token!;
    const live = await fixture.network.fetch("/api/v1/lobby/live", { headers: { authorization: `Bearer ${token}` } });
    assert.equal(live.status, 404);
    const socket = as(bob).live();
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => reject(new Error("A live room opened.")));
      socket.addEventListener("error", () => resolve());
    });
  });
});
