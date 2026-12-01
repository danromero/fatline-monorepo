import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { alice, bob, carol, erin, now, rejects, useCabin } from "./fixtures.ts";

/** The Lobby (docs/NETWORK.md, Lobby), on a network with LOBBY=on, and without. */

const fixture = useCabin({ LOBBY: "on" });
const { as } = fixture;

/** A live room's socket, what it has heard, and a wait for what it hears next. */
async function opened(socket: WebSocket) {
  const heard: string[] = [];
  socket.addEventListener("message", (event) => heard.push(String(event.data)));
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("The socket didn't open.")));
  });
  return {
    socket,
    heard,
    async next(wait = 3000) {
      for (const deadline = Date.now() + wait; heard.length === 0;) {
        if (Date.now() > deadline) throw new Error("Heard nothing.");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return heard.shift()!;
    },
    async closed() {
      const done = new Promise((resolve) => socket.addEventListener("close", resolve));
      socket.close(1000);
      await done;
    },
  };
}

describe("the Lobby", () => {
  test("the network says it has one", async () => {
    assert.equal((await as(bob).network()).lobby, true);
  });

  test("a line is everyone's at once, oldest first, and a later read asks for what's new", async () => {
    const first = await as(bob).say("anyone around for lunch?");
    assert.equal(first.username, "bob");
    assert.equal(first.ends, first.time + 60 * 60);
    const second = await as(carol).say("me,\nlanding in 20");
    assert.equal(second.text, "me, landing in 20", "one line");
    const page = await as(alice).lobby();
    const mine = page.lines.filter((line) => [first.id, second.id].includes(line.id));
    assert.deepEqual(mine.map((line) => line.text), ["anyone around for lunch?", "me, landing in 20"]);
    assert.deepEqual((await as(alice).lobby(first.id)).lines.map((line) => line.id), [second.id]);
  });

  test("who's here is who has it open, and Home's bar doesn't count", async () => {
    await as(erin).lobby(0, false);
    assert.ok(!(await as(alice).lobby()).here.some((person) => person.fid === erin.fid));
    const opened = await as(erin).lobby(0, true);
    assert.ok(opened.here.some((person) => person.fid === erin.fid), "counted at once");
    assert.ok((await as(alice).lobby()).here.some((person) => person.fid === erin.fid));
  });

  test("someone you muted is left out", async () => {
    const said = await as(carol).say("from carol");
    await as(alice).mute(carol.fid);
    const page = await as(alice).lobby();
    assert.ok(!page.lines.some((line) => line.id === said.id));
    assert.ok((await as(bob).lobby()).lines.some((line) => line.id === said.id), "still everyone else's");
    await as(alice).unmute(carol.fid);
  });

  test("the server holds a line's rules", async () => {
    await rejects(as(bob).say("   "), 400, /Say something/);
    await rejects(as(bob).say("x".repeat(281)), 400, /280/);
    await rejects(as(bob).say("abc‮def"), 400, /reverse or hide/);
    assert.ok(await as(bob).say("x".repeat(280)));
  });

  test("a line lasts six hours for an app that says lobby-6h, and an hour for older builds", async () => {
    as(bob).features = "feedback-replies, lobby-6h";
    try {
      const said = await as(bob).say("six hours");
      assert.equal(said.ends, said.time + 6 * 60 * 60);
      const line = (await as(bob).lobby(said.id - 1)).lines.find((each) => each.id === said.id);
      assert.equal(line?.ends, said.time + 6 * 60 * 60);
    } finally {
      as(bob).features = "";
    }
    const old = (await as(carol).lobby()).lines.at(-1)!;
    assert.equal(old.ends, old.time + 60 * 60, "builds 43 and 44 drop a line whose end isn't an hour on");
  });

  test("a line goes six hours after it's sent", async () => {
    const said = await as(bob).say("gone soon");
    await fixture.network.runHourly(now() + 60 * 60 + 60);
    for (const person of [alice, bob, carol, erin]) assert.equal(await as(person).signIn(), "approved");
    assert.ok((await as(alice).lobby()).lines.some((line) => line.id === said.id), "still there after an hour");
    await fixture.network.runHourly(now() + 6 * 60 * 60 + 60);
    for (const person of [alice, bob, carol, erin]) assert.equal(await as(person).signIn(), "approved");
    assert.ok(!(await as(alice).lobby()).lines.some((line) => line.id === said.id));
  });

  test("the live room says when to read: when someone comes, says something, or goes", async () => {
    assert.equal((await as(bob).network()).lobbyLive, true);
    await as(bob).lobby(0, true);
    const bobs = await opened(as(bob).live());
    await as(carol).lobby(0, true);
    const carols = await opened(as(carol).live());
    assert.equal(await bobs.next(), "new", "carol came");
    const said = await as(alice).say("live?");
    assert.equal(await bobs.next(), "new");
    assert.equal(await carols.next(), "new");
    assert.ok((await as(bob).lobby(said.id - 1)).lines.some((line) => line.id === said.id), "and the read has it");
    carols.socket.send("ping");
    assert.equal(await carols.next(), "pong", "kept alive without a read");
    assert.ok((await as(bob).lobby()).here.some((person) => person.fid === carol.fid));
    await carols.closed();
    assert.equal(await bobs.next(), "new", "carol went");
    assert.ok(!(await as(bob).lobby()).here.some((person) => person.fid === carol.fid), "and stops counting at once");
    assert.deepEqual(carols.heard, [], "nothing but new and pong goes down a socket");
    await bobs.closed();
  });

  test("only a member gets a live room, and only as a WebSocket", async () => {
    const stranger = new WebSocket(`ws://${fixture.network.host}/api/v1/lobby/live`);
    await assert.rejects(opened(stranger), /didn't open/);
    const token = as(bob).membership.token!;
    const plain = await fixture.network.fetch("/api/v1/lobby/live", { headers: { authorization: `Bearer ${token}` } });
    assert.equal(plain.status, 426);
  });

  test("removing a member takes their lines", async () => {
    const said = await as(erin).say("bye");
    await as(alice).removeMember(erin.fid);
    assert.ok(!(await as(bob).lobby()).lines.some((line) => line.id === said.id));
  });
});

