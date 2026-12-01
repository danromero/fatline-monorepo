import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import type { NetworkClient } from "../client/client.ts";
import type { PushSettings } from "../src/protocol/api.ts";
import { toHex } from "../src/protocol/protobuf.ts";
import { open } from "../src/protocol/push.ts";
import type { Note } from "../src/protocol/push.ts";
import { dayIn, nextSlot } from "../src/server/slots.ts";
import { alice, bob, carol, erin, now, useCabin } from "./fixtures.ts";
import { FakeRelay } from "./relay.ts";

/**
 * The cap a level promises, against the real Worker on a local D1 and a stand-in relay: three days of
 * the hourly job, run every hour, with a new post before each 9 and 21 o'clock. A device set to twice
 * a day hears of new posts at most twice in a day on its own clock, one set to replies and mentions
 * never, and replies still come at once to both. (The statement that counts is tested alone in
 * push-notes.test.ts, where a third in a day can be forced.)
 */

const relay = new FakeRelay();
await relay.start();
after(() => relay.stop());
after(() => assert.deepEqual(relay.problems, []));

const fixture = useCabin({ PUSH_RELAYS: relay.url });
const { as } = fixture;

const keys = new Map<string, Uint8Array>();
const handleFor = (name: string) => name.padEnd(22, "0");

async function listen(client: NetworkClient, name: string, choices: Partial<PushSettings> = {}) {
  const handle = handleFor(name);
  keys.set(handle, crypto.getRandomValues(new Uint8Array(32)));
  await client.setPush({ relay: relay.url, handle, key: toHex(keys.get(handle)!), tz: "UTC", ...choices });
}

/** Every note the relay has been handed since the last look, as [device, kind]. */
async function heard(): Promise<[string, Note["kind"]][]> {
  const out: [string, Note["kind"]][] = [];
  for (const sent of relay.taken().flat()) {
    const bytes = await open(keys.get(sent.handle)!, sent.sealed);
    assert.ok(bytes, "a note didn't open");
    out.push([sent.handle.replace(/0+$/, ""), (JSON.parse(new TextDecoder().decode(bytes)) as Note).kind]);
  }
  return out;
}

const nextSecond = () => new Promise((resolve) => setTimeout(resolve, 1100));
const HOUR = 60 * 60;

describe("the cap on notes about new posts", () => {
  test("three days of hourly runs: twice a day hears of posts at most twice a day, replies and mentions never", async () => {
    // Alice is in UTC and bob in Kolkata, both on twice a day; erin hears replies and mentions; carol posts.
    await listen(as(alice), "alice-phone");
    await listen(as(bob), "bob-phone", { tz: "Asia/Kolkata" });
    await listen(as(erin), "erin-phone", { level: "replies" });
    const zones = new Map([["alice-phone", "UTC"], ["bob-phone", "Asia/Kolkata"]]);
    const posts = new Map<string, number>();
    let summaries = 0;

    let at = Math.floor(now() / HOUR) * HOUR + 60;
    const slots = () => [nextSlot("UTC", at), nextSlot("Asia/Kolkata", at)];
    for (let hour = 0; hour < 72; hour++, at += HOUR) {
      // Something new before each slot, so every summary has a reason to go.
      if (slots().some((slot) => slot <= at + HOUR)) {
        await nextSecond();
        await as(carol).post({ text: `Post ${hour}` });
      }
      await fixture.network.runHourly(at);
      for (const [device, kind] of await heard()) {
        assert.equal(kind, "post", "nothing but summaries went");
        assert.notEqual(device, "erin-phone", "replies and mentions hears of no new post");
        const day = `${device} ${dayIn(zones.get(device)!, at)}`;
        posts.set(day, (posts.get(day) ?? 0) + 1);
        summaries++;
      }
    }
    assert.ok(summaries >= 10, `summaries went: ${summaries}`);
    for (const [day, count] of posts) assert.ok(count <= 2, `${day} heard of new posts ${count} times`);
  });

  test("a reply still comes at once, whatever the day has had", async () => {
    await nextSecond();
    const hello = await as(alice).post({ text: "Hello" });
    const there = await as(erin).post({ text: "There" });
    for (let reply = 0; reply < 3; reply++) {
      await as(carol).reply({ fid: alice.fid, hash: hello }, { text: `Hi ${reply}` });
      await as(carol).reply({ fid: erin.fid, hash: there }, { text: `Hi ${reply}` });
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    const notes = await heard();
    assert.deepEqual(notes.filter(([device]) => device === "alice-phone").map(([, kind]) => kind), ["reply", "reply", "reply"]);
    assert.deepEqual(notes.filter(([device]) => device === "erin-phone").map(([, kind]) => kind), ["reply", "reply", "reply"]);
  });
});
