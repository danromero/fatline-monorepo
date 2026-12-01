import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MessageType, signMessage } from "../src/protocol/messages.ts";
import { Protobuf } from "../src/protocol/protobuf.ts";
import { STORY_MARK } from "../src/protocol/text.ts";
import { bob, rejects, useCabin } from "./fixtures.ts";

/** A network without STORIES=on, as every network is unless its admin sets it: no stories anywhere. */

const fixture = useCabin();
const { as } = fixture;

describe("stories, on a network without them", () => {
  test("refuses a story and answers 404 to their routes", async () => {
    assert.equal((await as(bob).network()).stories, undefined);
    const body = new Protobuf();
    body.string(4, "Hello");
    body.string(7, STORY_MARK);
    const key = as(bob).membership.networkKey;
    await rejects(as(bob).submit(await signMessage(MessageType.castAdd, body.data, bob.fid, key)), 400, /Unexpected field/);
    await rejects(as(bob).stories(), 404);
    await rejects(as(bob).seen("0x" + "ab".repeat(20)), 404);
    await rejects(as(bob).views("0x" + "ab".repeat(20)), 404);
  });
});
