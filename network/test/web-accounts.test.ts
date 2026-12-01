import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { SoftPasskey } from "../client/passkey.ts";
import type { MyKey, NetworkInfo, Passkey, PasskeyMakeOptions } from "../src/protocol/api.ts";
import { fresh, joinWithDevice, makePasskey, openAccount, openWelcomeBack, passkeyOptions, passkeySignIn, startPasskeySignIn } from "../web/src/lib/account.ts";
import { BACKOFF, beginEntering, beginOpening, beginReturning, BUSY, EntryRefused, finish, finishQuestion, keptEntry, mayHaveAccount, ON_ITS_OWN_MS, oneTab, onVisit, recover, START_OVER_LINK_WARNING, START_OVER_WARNING, startOverWarning } from "../web/src/lib/entry.ts";
import type { Entry } from "../web/src/lib/entry.ts";
import type { Door } from "../web/src/lib/entry.ts";
import { browserKeys, browserTitle, onlyWayIn } from "../web/src/lib/ways.ts";
import { checkName, nameAtOnce, nameLine } from "../web/src/lib/names.ts";
import { Api, ApiError, Offline } from "../web/src/lib/api.ts";
import { newKey } from "../web/src/lib/keys.ts";
import type { Key } from "../web/src/lib/keys.ts";
import { askLink } from "../web/src/lib/link.ts";
import { ask, creationOptions, fromBase64url, madeAnswer, PasskeyTrouble, passkeyWords, requestOptions, toBase64url, usedAnswer } from "../web/src/lib/passkey.ts";
import type { Credentials } from "../web/src/lib/passkey.ts";
import { openSession } from "../web/src/lib/signin.ts";
import type { Identity } from "../web/src/lib/signin.ts";
import { memoryStore } from "../web/src/lib/store.ts";
import { alice, bob, useCabin } from "./fixtures.ts";

/**
 * The web app's way in with no phone (docs/NETWORK.md, Accounts and Passkeys): joining from an invite
 * with a username, making a passkey, and signing in with one, as its lib/account.ts and lib/passkey.ts
 * do it. Against the real Worker with WEB=on, with a passkey kept in memory standing in
 * for the browser's prompt, which no script can answer.
 */

const fixture = useCabin({ WEB: "on" });
const host = () => fixture.network.host;
const send = (path: string, init: RequestInit) => fixture.network.fetch(`/api/v1${path}`, init);
const browser = () => {
  const store = memoryStore();
  return { store, api: new Api(store, send) };
};
const bytes = (source: BufferSource | undefined) => new Uint8Array(source instanceof ArrayBuffer ? source : (source as ArrayBufferView).buffer.slice(0));
const buffer = (text: string) => fromBase64url(text).buffer;

/**
 * `navigator.credentials`, as a browser with a password manager answers it: passkeys kept in memory
 * (SoftPasskey), refusing to make a second for an account it has one for, as WebAuthn's
 * `excludeCredentials` asks. `fail` makes the next call throw what a browser throws.
 */
class FakeCredentials implements Credentials {
  readonly passkeys: SoftPasskey[] = [];
  fail: string | null = null;
  asked: (CredentialCreationOptions | CredentialRequestOptions)[] = [];

  private trouble() {
    const name = this.fail;
    this.fail = null;
    if (name) throw new DOMException("The browser said no.", name);
  }

  async create(options: CredentialCreationOptions): Promise<Credential | null> {
    this.asked.push(options);
    this.trouble();
    const asked = options.publicKey!;
    const excluded = (asked.excludeCredentials ?? []).map((each) => toBase64url(bytes(each.id)));
    if (this.passkeys.some((passkey) => excluded.includes(toBase64url(passkey.id)))) throw new DOMException("One is here already.", "InvalidStateError");
    const { passkey, response } = SoftPasskey.make({ rpId: asked.rp.id!, origin: `http://${host()}`, challenge: bytes(asked.challenge), userId: bytes(asked.user.id) });
    this.passkeys.push(passkey);
    return { id: response.id, rawId: buffer(response.id), type: "public-key", response: { clientDataJSON: buffer(response.clientDataJSON), attestationObject: buffer(response.attestationObject) } } as unknown as Credential;
  }

  async get(options: CredentialRequestOptions): Promise<Credential | null> {
    this.asked.push(options);
    this.trouble();
    const asked = options.publicKey!;
    const passkey = this.passkeys.findLast((each) => each.rpId === asked.rpId);
    if (!passkey) throw new DOMException("No passkey for this site.", "NotAllowedError");
    const used = passkey.use({ origin: `http://${host()}`, challenge: bytes(asked.challenge) });
    return {
      id: used.id, rawId: buffer(used.id), type: "public-key",
      response: { clientDataJSON: buffer(used.clientDataJSON), authenticatorData: buffer(used.authenticatorData), signature: buffer(used.signature), userHandle: buffer(used.userHandle) },
    } as unknown as Credential;
  }
}

/** An invite alice made, as the join screen reads it: whether it opens an account, and its ticket. */
async function invited() {
  const { code } = await fixture.as(alice).createInvite({});
  const answer = (await (await send(`/invites/${code}`, {})).json()) as { accounts?: boolean; ticket?: string };
  return { code, accounts: answer.accounts, ticket: answer.ticket! };
}

/** The join screen's whole flow: the account, the network key, the session, as joinWithPasskey runs it. */
async function joinAs(username: string, api: Api, store = memoryStore()) {
  const invite = await invited();
  const device = await newKey();
  const account = await openAccount(api, host(), invite.code, username, device);
  const { identity, status } = await joinWithDevice(api, host(), account.fid, device, { name: "Chrome on Mac" });
  assert.equal(status, "approved");
  await store.set("identity", identity);
  assert.equal(await openSession(api, store, identity), "approved");
  return { account, identity };
}

describe("passkey bytes", () => {
  test("go from the network's base64url to WebAuthn's bytes and back", () => {
    const every = Uint8Array.from({ length: 256 }, (_, index) => index);
    assert.deepEqual(fromBase64url(toBase64url(every)), every);
    assert.equal(toBase64url(Uint8Array.of(0xfb, 0xff)), "-_8", "url-safe, with no padding");
    assert.equal(toBase64url(Uint8Array.of(1, 2, 3, 4).subarray(1, 3)), toBase64url(Uint8Array.of(2, 3)), "only a view's own bytes");

    const made: PasskeyMakeOptions = {
      challenge: toBase64url(Uint8Array.of(9, 9, 9)), rp: { id: "pine.example", name: "Pine" }, user: { id: toBase64url(new TextEncoder().encode("1000000000001")), name: "ada", displayName: "ada" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }], excludeCredentials: [{ type: "public-key", id: toBase64url(Uint8Array.of(7)) }],
      authenticatorSelection: { residentKey: "required", userVerification: "required" }, attestation: "none", timeout: 300000,
    };
    const create = creationOptions(made).publicKey!;
    assert.deepEqual(bytes(create.challenge), Uint8Array.of(9, 9, 9));
    assert.equal(new TextDecoder().decode(bytes(create.user.id)), "1000000000001");
    assert.deepEqual(bytes(create.excludeCredentials![0]!.id), Uint8Array.of(7));
    assert.deepEqual(create.rp, made.rp);
    assert.deepEqual(create.authenticatorSelection, { ...made.authenticatorSelection, requireResidentKey: true });
    const get = requestOptions({ challenge: toBase64url(Uint8Array.of(5)), rpId: "pine.example", userVerification: "required", timeout: 300000 }).publicKey!;
    assert.deepEqual(bytes(get.challenge), Uint8Array.of(5));
    assert.equal(get.rpId, "pine.example");
    assert.equal(get.allowCredentials, undefined, "names no passkeys, so it says nothing about who's a member");

    const answered = { rawId: Uint8Array.of(1, 2).buffer, response: { clientDataJSON: Uint8Array.of(3).buffer, attestationObject: Uint8Array.of(4).buffer, authenticatorData: Uint8Array.of(5).buffer, signature: Uint8Array.of(6).buffer } } as unknown as Credential;
    assert.deepEqual(madeAnswer(answered), { clientDataJSON: "Aw", attestationObject: "BA" });
    assert.deepEqual(usedAnswer(answered), { id: "AQI", clientDataJSON: "Aw", authenticatorData: "BQ", signature: "Bg" });
    assert.throws(() => madeAnswer({ response: {} } as unknown as Credential), PasskeyTrouble);
  });
});

describe("what the browser says no with", () => {
  const credentials = new FakeCredentials();
  const kind = async (call: Promise<unknown>) => {
    try {
      await call;
    } catch (error) {
      return error instanceof PasskeyTrouble ? error.kind : String(error);
    }
    return "answered";
  };

  test("becomes a kind, and one plain sentence", async () => {
    const getting = (fake: Credentials | null) => ask(fake, (each) => each.get({}));
    assert.equal(await kind(getting(null)), "unsupported");
    credentials.fail = "NotAllowedError";
    assert.equal(await kind(getting(credentials)), "cancelled");
    credentials.fail = "InvalidStateError";
    assert.equal(await kind(getting(credentials)), "exists");
    credentials.fail = "UnknownError";
    assert.equal(await kind(getting(credentials)), "failed");
    assert.equal(await kind(ask({ create: async () => null, get: async () => null }, (each) => each.get({}))), "cancelled", "no answer is a closed prompt");

    assert.equal(passkeyWords(new PasskeyTrouble("unsupported"), "use"), "This browser can't use passkeys. Scan the code with Fatline on your iPhone instead.");
    assert.equal(passkeyWords(new PasskeyTrouble("unsupported"), "make"), "This browser can't save passkeys.");
    assert.equal(passkeyWords(new PasskeyTrouble("cancelled"), "use"), "No passkey was used. Try again when you're ready.");
    assert.equal(passkeyWords(new PasskeyTrouble("cancelled"), "make"), "No passkey was saved.");
    assert.equal(passkeyWords(new PasskeyTrouble("exists"), "make"), "This browser already has a passkey for your account.");
    assert.equal(passkeyWords(new Offline(), "use"), "You're offline. Try again when you're back.");
    assert.equal(passkeyWords(new ApiError(401, { code: "passkey-refused", message: "That passkey doesn't check out here." }), "use"), "That passkey didn't work here. Try again, or use another one.");
    assert.equal(passkeyWords(new ApiError(401, { code: "passkey-refused", message: "That took too long. Try again." }), "use"), "That took too long. Try again.", "an expired challenge, in the network's words");
    assert.equal(passkeyWords(new ApiError(401, { code: "passkey-refused" }), "make"), "That took too long. Try again.");
    assert.equal(passkeyWords(new ApiError(403, { code: "forbidden" }), "make"), "Sign in here with a passkey to manage them.");
    assert.equal(passkeyWords(new ApiError(409, { code: "device-known" }), "use"), "Something went wrong. Try again.");
    assert.equal(passkeyWords(new ApiError(409, { code: "passkey-known" }), "make"), "That passkey is already saved here.");
    assert.equal(passkeyWords(new ApiError(429, { message: "Too many requests. Try again in a minute." }), "use"), "Too many requests. Try again in a minute.");
  });
});

describe("the username box", () => {
  test("says what it can at once, and asks the network the rest with the invite's ticket", async () => {
    const { api } = browser();
    const { ticket, accounts } = await invited();
    assert.equal(accounts, true);
    assert.ok(ticket);

    assert.deepEqual(nameAtOnce(""), { state: "empty" });
    assert.deepEqual(nameAtOnce("  @"), { state: "empty" });
    assert.deepEqual(nameAtOnce("ada lovelace"), { state: "problem", name: "ada lovelace", problem: "characters" });
    assert.deepEqual(nameAtOnce("-ada"), { state: "problem", name: "-ada", problem: "hyphen" });
    assert.deepEqual(nameAtOnce("a".repeat(21)), { state: "problem", name: "a".repeat(21), problem: "too-long" });
    assert.deepEqual(nameAtOnce("Admin"), { state: "problem", name: "admin", problem: "reserved" });
    assert.equal(nameAtOnce("@Ada"), null, "a good name: the network says whether it's free");

    assert.deepEqual(await checkName(api, "@Uma", ticket), { state: "free", name: "uma" });
    assert.deepEqual(await checkName(api, "bob", ticket), { state: "problem", name: "bob", problem: "taken" }, "a Farcaster member's name");
    assert.deepEqual(await checkName(api, "uma", "not-a-ticket"), { state: "unknown", name: "uma" }, "a ticket the network refuses says nothing");

    assert.equal(nameLine({ state: "empty" }), "Letters, numbers and hyphens, up to 20.");
    assert.equal(nameLine({ state: "checking", name: "uma" }), "Checking @uma…");
    assert.equal(nameLine({ state: "free", name: "uma" }), "@uma is free. Letters, numbers and hyphens, up to 20.");
    assert.equal(nameLine({ state: "problem", name: "bob", problem: "taken" }), "@bob is taken.");
    assert.equal(nameLine({ state: "problem", name: "admin", problem: "reserved" }), "@admin isn't available.");
    assert.equal(nameLine({ state: "problem", name: "-a", problem: "hyphen" }), "Start and end with a letter or a number.");
    assert.equal(nameLine({ state: "problem", name: "a".repeat(21), problem: "too-long" }), "That's over 20 characters.");
    assert.equal(nameLine({ state: "unknown", name: "uma" }), "Letters, numbers and hyphens, up to 20.");
  });
});

describe("joining from an invite, in a browser", () => {
  const credentials = new FakeCredentials();
  const { api, store } = browser();
  let fid = 0;

  test("opens an account with a key of its own, joins, signs in, and reads the network", async () => {
    const { account, identity } = await joinAs("Ada", api, store);
    fid = account.fid;
    assert.equal(account.username, "ada");
    assert.equal(account.role, "member");
    assert.ok(account.fid >= 1_000_000_000_000);
    const network = (await api.read<NetworkInfo>("/network")).data;
    assert.equal(network.you.fid, fid);
    assert.equal(network.you.username, "ada");
    // Both keys are this browser's own, and neither can be read out.
    assert.deepEqual(Object.keys(identity).sort(), ["device", "fid", "host", "network"]);
    await assert.rejects(crypto.subtle.exportKey("pkcs8", identity.device!.pair.privateKey));
    const keys = (await api.read<{ keys: MyKey[] }>("/me/keys")).data.keys;
    assert.deepEqual(keys.map((key) => [key.label, key.name, key.current]), [[null, "Chrome on Mac", true]], "named, with no label, which would limit it");
    assert.deepEqual(await checkName(api, "ada", (await invited()).ticket), { state: "problem", name: "ada", problem: "taken" });
  });

  test("then makes a passkey, named for the browser, and lists it", async () => {
    const made = await makePasskey(api, credentials, "Chrome on Mac");
    assert.equal(made.label, "Chrome on Mac");
    const create = (credentials.asked.at(-1) as CredentialCreationOptions).publicKey!;
    assert.equal(create.rp.id, "localhost");
    assert.equal(create.user.name, "ada");
    const listed = (await api.request<{ passkeys: Passkey[] }>("GET", "/passkeys")).data.passkeys;
    assert.deepEqual(listed.map((each) => [each.id, each.label, each.used]), [[made.id, "Chrome on Mac", null]]);
  });

  test("won't make a second passkey for the account on the same browser, and says why", async () => {
    await assert.rejects(makePasskey(api, credentials, "Chrome on Mac"), (error: unknown) => error instanceof PasskeyTrouble && error.kind === "exists");
  });

  test("is in all the same when the passkey prompt is closed", async () => {
    const other = browser();
    await joinAs("bea", other.api, other.store);
    const closing = new FakeCredentials();
    closing.fail = "NotAllowedError";
    await assert.rejects(makePasskey(other.api, closing, "Safari on Mac"), (error: unknown) => passkeyWords(error, "make") === "No passkey was saved.");
    await assert.rejects(makePasskey(other.api, null, "A browser"), (error: unknown) => passkeyWords(error, "make") === "This browser can't save passkeys.");
    assert.equal((await other.api.read<NetworkInfo>("/network")).data.you.username, "bea");
    assert.deepEqual((await other.api.request<{ passkeys: Passkey[] }>("GET", "/passkeys")).data.passkeys, []);
  });

  test("gets the same account when it asks again with the same key, after a lost answer", async () => {
    const other = browser();
    const { code } = await invited();
    const device = await newKey();
    const first = await openAccount(other.api, host(), code, "cleo", device);
    const again = await openAccount(other.api, host(), code, "cleo", device);
    assert.deepEqual(again, first);
    await assert.rejects(openAccount(other.api, host(), code, "dora", await newKey()), (error: unknown) => error instanceof ApiError && error.status === 404, "the invite was spent");
  });

  test("says the network's words for a name that's gone", async () => {
    const { code } = await invited();
    await assert.rejects(openAccount(browser().api, host(), code, "ada", await newKey()), (error: unknown) => error instanceof ApiError && error.status === 409 && error.message === "That username is taken.");
  });

  describe("and signing in with that passkey on another browser", () => {
    test("lets a new device key in, which joins and signs in as the same member", async () => {
      const other = browser();
      const start = await startPasskeySignIn(other.api);
      assert.ok(fresh(start));
      assert.ok(!fresh(start, Date.now() + 4 * 60_000), "a challenge asked 4 minutes ago is asked again");
      const { account, device } = await passkeySignIn(other.api, credentials, host(), start);
      assert.equal(account.fid, fid);
      assert.equal(account.username, "ada");
      const { identity, status } = await joinWithDevice(other.api, host(), account.fid, device, { name: "Safari on Mac" });
      assert.equal(status, "approved");
      assert.equal(await openSession(other.api, other.store, identity), "approved");
      assert.equal((await other.api.read<NetworkInfo>("/network")).data.you.fid, fid);
      const listed = (await api.request<{ passkeys: Passkey[] }>("GET", "/passkeys")).data.passkeys;
      assert.ok(listed[0]!.used, "the passkey says it was used");
    });

    test("is refused, in a plain sentence, for a passkey this network doesn't know", async () => {
      const other = browser();
      const stranger = new FakeCredentials();
      stranger.passkeys.push(SoftPasskey.make({ rpId: "localhost", origin: `http://${host()}`, challenge: new Uint8Array(32), userId: new Uint8Array(4) }).passkey);
      await assert.rejects(passkeySignIn(other.api, stranger, host(), await startPasskeySignIn(other.api)), (error: unknown) =>
        error instanceof ApiError && error.status === 401 && passkeyWords(error, "use") === "That passkey didn't work here. Try again, or use another one.");
    });

    test("a challenge serves one sign-in", async () => {
      const other = browser();
      const start = await startPasskeySignIn(other.api);
      await passkeySignIn(other.api, credentials, host(), start);
      await assert.rejects(passkeySignIn(browser().api, credentials, host(), start), (error: unknown) => error instanceof ApiError && error.status === 401);
    });

    test("closing the prompt sends nothing", async () => {
      const other = browser();
      credentials.fail = "NotAllowedError";
      await assert.rejects(passkeySignIn(other.api, credentials, host(), await startPasskeySignIn(other.api)), (error: unknown) => passkeyWords(error, "use") === "No passkey was used. Try again when you're ready.");
    });
  });

  test("removes a passkey, and the signed-in browsers stay", async () => {
    const [listed] = (await api.request<{ passkeys: Passkey[] }>("GET", "/passkeys")).data.passkeys;
    assert.equal((await api.request("DELETE", `/passkeys/${listed!.id}`)).status, 204);
    assert.deepEqual((await api.request<{ passkeys: Passkey[] }>("GET", "/passkeys")).data.passkeys, []);
    assert.equal((await api.read<NetworkInfo>("/network")).data.you.fid, fid);
  });
});

describe("a browser a phone signed in by scanning", () => {
  test("sees the member's passkeys, and can't make one", async () => {
    const { api, store } = browser();
    const key = await newKey();
    await fixture.as(bob).approveBrowser(key.publicKey, "Chrome on Mac");
    const answer = await askLink(api, host(), key);
    const identity: Identity = { fid: answer.fid, host: host(), network: key };
    assert.equal(await openSession(api, store, identity), "approved");
    assert.deepEqual((await api.request<{ passkeys: Passkey[] }>("GET", "/passkeys")).data.passkeys, []);
    await assert.rejects(passkeyOptions(api), (error: unknown) => error instanceof ApiError && error.status === 403 && passkeyWords(error, "make") === "Sign in here with a passkey to manage them.");
    await assert.rejects(makePasskey(api, new FakeCredentials(), "Chrome on Mac"), (error: unknown) => error instanceof ApiError && error.status === 403);
  });
});

describe("the network's answers the screens read", () => {
  test("say it keeps accounts, so the sign-in screen offers a passkey", async () => {
    assert.equal(((await (await send("/", {})).json()) as { accounts?: boolean }).accounts, true);
  });
});

/**
 * The flows as the app runs them (lib/entry.ts), with a connection that fails chosen calls: before the
 * network sees them (offline), after it answered (a lost answer), or with a 429.
 */
type Failure = { path: RegExp; how: "before" | "after" | 429 | Response };
function flaky() {
  const failures: Failure[] = [];
  const calls: string[] = [];
  const flakySend = async (path: string, init: RequestInit) => {
    calls.push(`${init.method} ${path.replace(/\?.*$/, "")}`);
    const at = failures.findIndex((failure) => failure.path.test(path));
    if (at < 0) return send(path, init);
    const [failure] = failures.splice(at, 1);
    if (failure!.how instanceof Response) return failure!.how;
    if (failure!.how === 429) return new Response(JSON.stringify({ message: "Too many requests. Try again in a minute.", code: "too-many" }), { status: 429 });
    if (failure!.how === "after") await (await send(path, init)).arrayBuffer();
    throw new TypeError("The connection went.");
  };
  const store = memoryStore();
  const waited: number[] = [];
  const lines: string[] = [];
  const door: Door = {
    api: new Api(store, flakySend), store, host: host(), name: "Chrome on Mac",
    wait: async (ms) => void waited.push(ms), busy: (line) => void lines.push(line),
  };
  /** The same computer after a reload: what it kept, a new page. */
  const reload = (): Door => ({ ...door, api: new Api(store, flakySend) });
  return { door, store, failures, calls, waited, lines, reload, fail: (path: RegExp, how: Failure["how"]) => void failures.push({ path, how }) };
}

const offline = (error: unknown) => error instanceof Offline;
const myKeys = async (api: Api) => (await api.request<{ keys: MyKey[] }>("GET", "/me/keys")).data.keys;
const myPasskeys = async (api: Api) => (await api.request<{ passkeys: Passkey[] }>("GET", "/passkeys")).data.passkeys;

describe("opening an account, step by step", () => {
  test("keeps the device key, invite and name before sending, and a lost answer to /accounts costs nothing", async () => {
    const browser = flaky();
    const { code } = await fixture.as(alice).createInvite({ uses: 1 });
    const entry = await beginOpening(browser.door, code, "@Dan");
    const kept = (await keptEntry(browser.store, host()))!;
    assert.equal(kept.username, "dan");
    assert.equal(kept.invite, code);
    assert.ok(kept.device.publicKey.length === 32 && !kept.account);
    browser.fail(/^\/accounts$/, "after");
    await assert.rejects(finish(browser.door, entry), offline);
    assert.ok(!(await keptEntry(browser.store, host()))!.account, "no answer, so no account known, and the same key kept");

    const { identity, standing } = await finish(browser.door, (await keptEntry(browser.store, host()))!);
    assert.equal(standing, "approved");
    assert.equal(await keptEntry(browser.store, host()), undefined, "gone once the session is kept");
    assert.ok(await browser.store.get("session"));
    assert.deepEqual(Object.keys((await browser.store.get<Identity>("identity"))!).sort(), ["device", "fid", "host", "network"]);
    const names = (await fixture.as(alice).members()).filter((member) => member.username === "dan");
    assert.deepEqual(names.map((member) => member.fid), [identity.fid], "one account");
    await assert.rejects(openAccount(new Api(memoryStore(), send), host(), code, "eve", await newKey()), (error: unknown) => error instanceof ApiError && error.status === 404, "the invite was used once");
    // Not Now on the passkey step: in all the same, with none.
    assert.deepEqual(await myPasskeys(browser.door.api), []);
    assert.equal((await browser.door.api.read<NetworkInfo>("/network")).data.you.username, "dan");
  });

  test("tries /join again with the same network key after it failed", async () => {
    const browser = flaky();
    const entry = await beginOpening(browser.door, (await invited()).code, "fay");
    browser.fail(/^\/join$/, "before");
    await assert.rejects(finish(browser.door, entry), offline);
    const kept = (await keptEntry(browser.store, host()))!;
    assert.ok(kept.account && kept.network && !kept.joined, "the account and the network key are kept");
    assert.equal(await browser.store.get("identity"), undefined);
    assert.equal((await finish(browser.door, kept)).standing, "approved");
    const keys = await myKeys(browser.door.api);
    assert.deepEqual(keys.map((key) => [key.name, key.current]), [["Chrome on Mac", true]]);
  });

  test("picks up after a reload in the middle of the join, from what this computer kept", async () => {
    const browser = flaky();
    const entry = await beginOpening(browser.door, (await invited()).code, "gil");
    browser.fail(/^\/join$/, "after");
    await assert.rejects(finish(browser.door, entry), offline);
    const page = browser.reload();
    const kept = await keptEntry(page.store, host());
    assert.ok(kept?.account, "a reload finds the entry");
    assert.equal(await keptEntry(page.store, "elsewhere.example"), undefined, "only for its own network");
    assert.equal((await finish(page, kept!)).standing, "approved");
    assert.equal((await myKeys(page.api)).length, 1, "the join that went through and its retry are one key");
  });

  test("tries /session again once the join went through", async () => {
    const browser = flaky();
    const entry = await beginOpening(browser.door, (await invited()).code, "hal");
    browser.fail(/^\/session$/, "before");
    await assert.rejects(finish(browser.door, entry), offline);
    const kept = (await keptEntry(browser.store, host()))!;
    assert.ok(kept.joined && (await browser.store.get("identity")), "the identity is kept, so only the session is left");
    assert.equal((await finish(browser.door, kept)).standing, "approved");
    assert.deepEqual(browser.calls.filter((call) => call === "POST /join"), ["POST /join"], "joined once");
  });

  test("waits out a 429 and carries on, saying so", async () => {
    const browser = flaky();
    const entry = await beginOpening(browser.door, (await invited()).code, "ida");
    browser.fail(/^\/accounts$/, 429);
    browser.fail(/^\/join$/, 429);
    browser.fail(/^\/join$/, 429);
    assert.equal((await finish(browser.door, entry)).standing, "approved");
    assert.deepEqual(browser.waited, [BACKOFF[0], BACKOFF[0], BACKOFF[1]]);
    assert.deepEqual([...new Set(browser.lines)], [BUSY]);
    assert.equal(BUSY, "Lots of sign-ins from this address. Trying again in a moment.");
  });

  test("gives up on a name someone has, or an invite that's gone, and forgets the entry", async () => {
    const taken = flaky();
    await assert.rejects(finish(taken.door, await beginOpening(taken.door, (await invited()).code, "dan")), (error: unknown) => error instanceof EntryRefused && error.to === "join" && error.message === "That username is taken.");
    assert.equal(await keptEntry(taken.store, host()), undefined);
    const gone = flaky();
    const { code } = await fixture.as(alice).createInvite({});
    await fixture.as(alice).revokeInvite(code);
    await assert.rejects(finish(gone.door, await beginOpening(gone.door, code, "jo")), (error: unknown) => error instanceof EntryRefused && error.to === "join");
    assert.equal(await keptEntry(gone.store, host()), undefined);
  });
});

describe("signing in with a passkey, step by step", () => {
  test("keeps the device the passkey let in, so a failed /join asks for no second passkey", async () => {
    const owner = flaky();
    const credentials = new FakeCredentials();
    await finish(owner.door, await beginOpening(owner.door, (await invited()).code, "kim"));
    await makePasskey(owner.door.api, credentials, "Chrome on Mac");

    const browser = flaky();
    const let_in = await passkeySignIn(browser.door.api, credentials, host(), await startPasskeySignIn(browser.door.api));
    const entry = await beginEntering(browser.door, let_in.account, let_in.device);
    browser.fail(/^\/join$/, "before");
    await assert.rejects(finish(browser.door, entry), offline);
    const page = browser.reload();
    const kept = (await keptEntry(page.store, host()))!;
    assert.equal(kept.kind, "entering");
    assert.equal((await finish(page, kept)).standing, "approved");
    assert.equal(credentials.asked.filter((options) => "publicKey" in options && !("rp" in options.publicKey!)).length, 1, "one prompt");
    assert.deepEqual(browser.calls.filter((call) => call === "POST /passkeys/signin"), ["POST /passkeys/signin"], "one device let in");
    assert.equal((await page.api.read<NetworkInfo>("/network")).data.you.username, "kim");
  });
});

describe("the last way in", () => {
  test("is this browser when it holds a device key and the member has no passkey", async () => {
    assert.equal(onlyWayIn(true, true, []), true);
    assert.equal(onlyWayIn(true, true, null), true, "not known yet: ask");
    assert.equal(onlyWayIn(true, true, [{ id: "a", label: null, added: 0, used: null, synced: true }]), false);
    assert.equal(onlyWayIn(true, false, []), false, "a browser a phone signed in: the phone is the way in");
    assert.equal(onlyWayIn(false, true, []), false);

    const browser = flaky();
    await finish(browser.door, await beginOpening(browser.door, (await invited()).code, "lou"));
    assert.equal(onlyWayIn(true, true, await myPasskeys(browser.door.api)), true);
    await makePasskey(browser.door.api, new FakeCredentials(), "Chrome on Mac");
    assert.equal(onlyWayIn(true, true, await myPasskeys(browser.door.api)), false);
  });
});

describe("Settings › Browsers", () => {
  test("lists a browser that joined with a key of its own by its name, and ends it from another", async () => {
    const credentials = new FakeCredentials();
    const first = flaky();
    await finish(first.door, await beginOpening(first.door, (await invited()).code, "max"));
    await makePasskey(first.door.api, credentials, "Chrome on Mac");
    const second = flaky();
    second.door.name = "Safari on Mac";
    const let_in = await passkeySignIn(second.door.api, credentials, host(), await startPasskeySignIn(second.door.api));
    const { identity } = await finish(second.door, await beginEntering(second.door, let_in.account, let_in.device));

    const own = (await first.store.get<Identity>("identity"))!;
    const hex = (key: Key) => [...key.publicKey].reduce((text, byte) => text + byte.toString(16).padStart(2, "0"), "0x");
    const listed = browserKeys(await myKeys(first.door.api), hex(own.network));
    assert.deepEqual(listed.map(browserTitle).sort(), ["Chrome on Mac", "Safari on Mac"]);
    const other = listed.find((key) => key.key === hex(identity.network))!;
    assert.equal(other.current, false);
    assert.equal((await first.door.api.request("DELETE", `/me/keys/${other.key}`)).status, 204);
    await assert.rejects(second.door.api.request("GET", "/network"), (error: unknown) => error instanceof ApiError && error.status === 401);
    await assert.rejects(joinWithDevice(second.door.api, host(), identity.fid, identity.device!, { name: "Safari on Mac" }), (error: unknown) => error instanceof ApiError,
      "its device is ended with its last key, so it can't come back by itself");
    assert.deepEqual(browserKeys([{ key: "0xapp", label: null, added: 0, current: false, signedIn: true }], "0xother"), [], "an app's own key isn't a browser");
  });
});

const hex = (key: Key) => [...key.publicKey].reduce((text, byte) => text + byte.toString(16).padStart(2, "0"), "0x");
/** An answer from something in front of the network: a status, and no code of the network's. */
const portal = (status: number) => new Response("<html>Sign in to the Wi-Fi</html>", { status, headers: { "content-type": "text/html" } });
/** One of the network's own answers. */
const answer = (status: number, message: string, code: string) => new Response(JSON.stringify({ message, code }), { status });

describe("what ends an entry, and what doesn't", () => {
  test("a page in front of the network answering 403 or 400 to /accounts is no proof nothing was opened", async () => {
    const browser = flaky();
    const entry = await beginOpening(browser.door, (await invited()).code, "nia");
    assert.equal(mayHaveAccount(entry), false, "nothing sent yet: Start Over needn't ask");
    browser.fail(/^\/accounts$/, portal(403));
    await assert.rejects(finish(browser.door, entry), (error: unknown) => error instanceof ApiError && !(error instanceof EntryRefused));
    const kept = (await keptEntry(browser.store, host()))!;
    assert.ok(kept.asked && mayHaveAccount(kept), "kept, and Start Over now asks first");
    browser.fail(/^\/accounts$/, portal(400));
    await assert.rejects(finish(browser.door, kept), ApiError);
    assert.ok(await keptEntry(browser.store, host()));
    assert.equal((await finish(browser.door, (await keptEntry(browser.store, host()))!)).standing, "approved");
  });

  test("a key the network already has for someone ends it, back at the join form", async () => {
    const first = flaky();
    await finish(first.door, await beginOpening(first.door, (await invited()).code, "omar"));
    const taken = (await first.store.get<Identity>("identity"))!.device!;
    const second = flaky();
    const entry: Entry = { ...(await beginOpening(second.door, (await invited()).code, "pia")), device: taken };
    await assert.rejects(finish(second.door, entry), (error: unknown) => error instanceof EntryRefused && error.to === "join");
    assert.equal(await keptEntry(second.store, host()), undefined);
  });

  test("a device that was signed out ends it, at the sign-in screen", async () => {
    const browser = flaky();
    const { identity } = await finish(browser.door, await beginOpening(browser.door, (await invited()).code, "quin"));
    await browser.door.api.request("DELETE", `/me/keys/${hex(identity.network)}`);
    const again = flaky();
    const entry = await beginEntering(again.door, { fid: identity.fid, username: "quin", role: "member" }, identity.device!);
    await assert.rejects(finish(again.door, entry), (error: unknown) => error instanceof EntryRefused && error.to === "signin");
    assert.equal(await keptEntry(again.store, host()), undefined, "no Finishing screen left to come back to");
  });

  test("a session the network has no key for joins again with a new network key, once", async () => {
    const browser = flaky();
    const entry = await beginOpening(browser.door, (await invited()).code, "rio");
    browser.fail(/^\/session$/, answer(401, "This network doesn't know that key. Join again.", "signed-out"));
    assert.equal((await finish(browser.door, entry)).standing, "approved");
    assert.deepEqual(browser.calls.filter((call) => call === "POST /join"), ["POST /join", "POST /join"]);
  });

  test("a clock that's off leaves the entry to try again", async () => {
    const browser = flaky();
    const entry = await beginOpening(browser.door, (await invited()).code, "sol");
    browser.fail(/^\/join$/, answer(401, "Your device's clock is off. Check the time and try again.", "signed-out"));
    await assert.rejects(finish(browser.door, entry), (error: unknown) => error instanceof ApiError && !(error instanceof EntryRefused));
    assert.ok((await keptEntry(browser.store, host()))?.account);
  });
});

describe("a visit that finds an entry", () => {
  test("carries on by itself only with a fresh account being opened", async () => {
    const browser = flaky();
    const now = Date.now();
    const opening = await beginOpening(browser.door, "CODE", "tia", now);
    assert.equal(onVisit(opening, now + 60_000), "run");
    assert.equal(onVisit(opening, now + ON_ITS_OWN_MS + 1), "ask", "left a while");
    assert.equal(finishQuestion(opening), "Finish opening @tia?");
    const entering = await beginEntering(browser.door, { fid: 1_000_000_000_009, username: "uma", role: "member" }, await newKey(), now);
    assert.equal(onVisit(entering, now), "ask", "a passkey sign-in someone may have left");
    assert.equal(onVisit(entering, now + 24 * 60 * 60_000 + 1), "drop", "and past a day it goes unasked");
    assert.equal(onVisit(opening, now + 30 * 24 * 60 * 60_000), "ask", "an account being opened is never dropped");
    assert.equal(finishQuestion(entering), "Finish signing in as @uma?");
    assert.equal(mayHaveAccount(entering), false);
  });

  test("runs one tab at a time, or at once where there are no locks", async () => {
    const order: string[] = [];
    await Promise.all([oneTab(async () => void order.push("a")), oneTab(async () => void order.push("b"))]);
    assert.deepEqual(order.sort(), ["a", "b"]);
  });
});

describe("getting back in with the device key", () => {
  test("joins with a new network key when only the network key is gone", async () => {
    const browser = flaky();
    const { identity } = await finish(browser.door, await beginOpening(browser.door, (await invited()).code, "vic"));
    const lost: Identity = { ...identity, network: await newKey() };
    const recovered = await recover(browser.door, lost);
    assert.equal(recovered.result, "rejoined");
    assert.ok("identity" in recovered && hex(recovered.identity.network) !== hex(lost.network));
    assert.equal((await browser.door.api.read<NetworkInfo>("/network")).data.you.username, "vic");
  });

  test("keeps the keys when it can't reach the network, and forgets only on the network's word", async () => {
    const browser = flaky();
    const { identity } = await finish(browser.door, await beginOpening(browser.door, (await invited()).code, "wes"));
    const lost: Identity = { ...identity, network: await newKey() };
    browser.fail(/^\/join$/, "before");
    assert.deepEqual(await recover(browser.door, lost), { result: "unreachable" }, "offline");
    browser.fail(/^\/join$/, 429);
    assert.deepEqual(await recover(browser.door, lost), { result: "unreachable" }, "a 429");
    browser.fail(/^\/join$/, portal(403));
    assert.deepEqual(await recover(browser.door, lost), { result: "unreachable" }, "a page in front of the network");
    await browser.door.api.request("DELETE", `/me/keys/${hex(identity.network)}`);
    assert.deepEqual(await recover(browser.door, lost), { result: "refused" }, "signed out: the device is done");
  });
});

describe("a passkey sign-in", () => {
  test("keeps its device key across a lost answer, so the network lets in one device", async () => {
    const owner = flaky();
    const credentials = new FakeCredentials();
    const { identity } = await finish(owner.door, await beginOpening(owner.door, (await invited()).code, "xan"));
    await makePasskey(owner.door.api, credentials, "Chrome on Mac");
    const browser = flaky();
    const first = await startPasskeySignIn(browser.door.api);
    browser.fail(/^\/passkeys\/signin$/, "after");
    await assert.rejects(passkeySignIn(browser.door.api, credentials, host(), first), offline);
    const again = await startPasskeySignIn(browser.door.api, first.device);
    const let_in = await passkeySignIn(browser.door.api, credentials, host(), again);
    assert.equal(let_in.account.fid, identity.fid);
    assert.equal(hex(let_in.device), hex(first.device), "the same key, taken again");
  });
});

/**
 * A welcome-back link opened in the web app (docs/NETWORK.md, Welcome-back links), as app.ts runs it:
 * a device key made and kept with the link's code, `POST /welcome-back`, then the join, the session and
 * the passkey step. For a member with no phone, such as a network's Mac-only members after it leaves Farcaster.
 */
describe("a welcome-back link, in a browser", () => {
  /** One of the network's own accounts, signed in on a browser it then loses, and the admin's link for it. */
  async function lost(username: string) {
    const first = flaky();
    const { identity } = await finish(first.door, await beginOpening(first.door, (await invited()).code, username));
    const { code } = await fixture.as(alice).welcomeBack(identity.fid);
    return { fid: identity.fid, code, first };
  }

  test("signs a new browser in with a key of its own, which then saves a passkey that signs in elsewhere", async () => {
    const { fid, code } = await lost("rava");
    const browser = flaky();
    const entry = await beginReturning(browser.door, code);
    const kept = (await keptEntry(browser.store, host()))!;
    assert.equal(kept.kind, "returning");
    assert.equal(kept.link, code);
    assert.ok(kept.device.publicKey.length === 32 && !kept.account && !kept.asked, "kept before anything is sent");

    const { identity, standing } = await finish(browser.door, entry);
    assert.equal(standing, "approved");
    assert.equal(identity.fid, fid);
    assert.equal(hex(identity.device!), hex(kept.device), "the key it kept is the one let in");
    assert.equal(await keptEntry(browser.store, host()), undefined, "gone once the session is kept");
    assert.equal((await browser.door.api.read<NetworkInfo>("/network")).data.you.username, "rava");
    assert.deepEqual((await myKeys(browser.door.api)).filter((key) => key.current).map((key) => key.name), ["Chrome on Mac"]);

    // The passkey step: this browser holds a device key, so it can save one, and it lets the next browser in.
    const credentials = new FakeCredentials();
    await makePasskey(browser.door.api, credentials, "Chrome on Mac");
    const next = flaky();
    const let_in = await passkeySignIn(next.door.api, credentials, host(), await startPasskeySignIn(next.door.api));
    assert.equal(let_in.account.fid, fid);
    assert.equal((await finish(next.door, await beginEntering(next.door, let_in.account, let_in.device))).standing, "approved");

    // Good once: a second browser with the same link gets the network's words, at the sign-in screen.
    const late = flaky();
    await assert.rejects(finish(late.door, await beginReturning(late.door, code)),
      (error: unknown) => error instanceof EntryRefused && error.to === "signin" && /already used/.test(error.message));
    assert.equal(await keptEntry(late.store, host()), undefined);
  });

  test("a lost answer to /welcome-back costs nothing: the same key asks again, and the network answers the same", async () => {
    const { fid, code, first } = await lost("rbea");
    const browser = flaky();
    const entry = await beginReturning(browser.door, code);
    browser.fail(/^\/welcome-back$/, "after");
    await assert.rejects(finish(browser.door, entry), offline);
    const kept = (await keptEntry(browser.store, host()))!;
    assert.ok(kept.asked && !kept.account && kept.link === code, "no answer, so whose it is isn't known; the key and the code are kept");
    assert.equal(startOverWarning(kept), START_OVER_LINK_WARNING, "the link may be spent, so Start Over asks first");

    const page = browser.reload();
    const { identity, standing } = await finish(page, (await keptEntry(page.store, host()))!);
    assert.equal(standing, "approved");
    assert.equal(identity.fid, fid);
    assert.deepEqual(browser.calls.filter((call) => call === "POST /welcome-back"), ["POST /welcome-back", "POST /welcome-back"]);
    assert.equal((await myKeys(first.door.api)).length, 2, "the lost browser's key and this one's: one device let in");
  });

  test("picks up after a reload in the middle of the join, and tries /session again", async () => {
    const { code } = await lost("rcy");
    const browser = flaky();
    const entry = await beginReturning(browser.door, code);
    browser.fail(/^\/join$/, "before");
    await assert.rejects(finish(browser.door, entry), offline);
    const kept = (await keptEntry(browser.store, host()))!;
    assert.ok(kept.account?.username === "rcy" && kept.network && !kept.joined, "whose it is, and the network key, are kept");
    assert.equal(finishQuestion(kept), "Finish signing in as @rcy?");
    const page = browser.reload();
    browser.fail(/^\/session$/, "before");
    await assert.rejects(finish(page, kept), offline);
    assert.equal((await finish(page, (await keptEntry(page.store, host()))!)).standing, "approved");
    assert.deepEqual(browser.calls.filter((call) => call === "POST /welcome-back"), ["POST /welcome-back"], "the link was sent once");
    assert.deepEqual(browser.calls.filter((call) => call === "POST /join"), ["POST /join", "POST /join"]);
  });

  test("a link that's used or ended ends it at the sign-in screen; a page in front of the network doesn't", async () => {
    const { fid, code } = await lost("rdee");
    const newer = await fixture.as(alice).welcomeBack(fid);
    const ended = flaky();
    await assert.rejects(finish(ended.door, await beginReturning(ended.door, code)),
      (error: unknown) => error instanceof EntryRefused && error.to === "signin" && error.message === "That link was already used, or it's more than a day old. Ask for a new one.");
    assert.equal(await keptEntry(ended.store, host()), undefined, "a new link ended this one");

    const browser = flaky();
    const entry = await beginReturning(browser.door, newer.code);
    assert.equal(startOverWarning(entry), null, "nothing sent yet: Start Over needn't ask");
    browser.fail(/^\/welcome-back$/, portal(404));
    await assert.rejects(finish(browser.door, entry), (error: unknown) => error instanceof ApiError && !(error instanceof EntryRefused));
    browser.fail(/^\/welcome-back$/, 429);
    assert.equal((await finish(browser.door, (await keptEntry(browser.store, host()))!)).standing, "approved", "waits out a 429, and goes on");
    assert.deepEqual(browser.lines, [BUSY]);
  });

  test("a key the network already has ends it", async () => {
    const { code, first } = await lost("reli");
    const taken = (await first.store.get<Identity>("identity"))!.device!;
    const browser = flaky();
    const entry: Entry = { ...(await beginReturning(browser.door, code)), device: taken };
    await assert.rejects(finish(browser.door, entry), (error: unknown) => error instanceof EntryRefused && error.to === "signin" && /new link/.test(error.message));
    assert.equal(await keptEntry(browser.store, host()), undefined);
  });

  test("a visit that finds one asks first, without a name until the link has said whose it is, and drops it after a day", async () => {
    const browser = flaky();
    const now = Date.now();
    const returning = await beginReturning(browser.door, "c".repeat(43), now);
    assert.equal(onVisit(returning, now), "ask", "someone else may have left it on a shared computer");
    assert.equal(onVisit(returning, now + 24 * 60 * 60_000 + 1), "drop", "a link is good for a day anyway");
    assert.equal(finishQuestion(returning), "Finish signing in?");
    assert.equal(finishQuestion({ ...returning, account: { fid: 1_000_000_000_010, username: "fin", role: "member" } }), "Finish signing in as @fin?");
    assert.equal(startOverWarning({ ...returning, asked: true }), START_OVER_LINK_WARNING);
    assert.equal(startOverWarning({ ...(await beginOpening(browser.door, "CODE", "gus", now)), asked: true }), START_OVER_WARNING, "an account's words are as they were");
  });

  test("the call alone: the network's answer, and a signature that isn't the key's is refused", async () => {
    const { fid, code } = await lost("rhana");
    const { api } = browser();
    const device = await newKey();
    assert.deepEqual(await openWelcomeBack(api, host(), code, device), { fid, username: "rhana", role: "member" });
    assert.deepEqual(await openWelcomeBack(api, host(), code, device), { fid, username: "rhana", role: "member" }, "the same answer, asked again");
    await assert.rejects(openWelcomeBack(api, host(), code, await newKey()), (error: unknown) => error instanceof ApiError && error.code === "link-used");
  });
});
