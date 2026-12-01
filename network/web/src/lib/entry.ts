import type { Account } from "../../../src/protocol/api.ts";
import { usernameKey } from "../../../src/protocol/usernames.ts";
import { openAccount, openWelcomeBack, joinWithDevice } from "./account.ts";
import { ApiError, Offline } from "./api.ts";
import type { Api } from "./api.ts";
import { newKey } from "./keys.ts";
import type { Key } from "./keys.ts";
import { openSession } from "./signin.ts";
import type { Identity, Standing } from "./signin.ts";
import type { Store } from "./store.ts";

/**
 * Getting in with a key of this browser's own, step by step, so nothing is lost on the way
 * (docs/NETWORK.md, Accounts, Passkeys and Welcome-back links). Before anything is sent, what the steps
 * need is kept on this computer as an entry: for opening an account, the device key, the invite and the
 * username; for a passkey sign-in, the device key the passkey let in and whose it is; for a welcome-back
 * link, the device key and the link's code. Each try, and a reload, picks up from the step that didn't
 * finish (`POST /accounts` or `POST /welcome-back`, which answer the same device the same account, then
 * `POST /join` with the same network key, then `POST /session`), and the entry goes once the session is
 * kept. So an account is never opened, and a link never spent, for a key this browser then forgets.
 *
 * Only the network's own answers, by their codes, end an entry: a page in front of the network (a
 * captive portal, a proxy) can answer any status, with no code, and that's a reason to try again.
 */

export interface Entry {
  host: string;
  /** opening: an account from an invite. entering: a device a passkey let in. returning: a device a welcome-back link lets in. */
  kind: "opening" | "entering" | "returning";
  device: Key;
  /** When it was begun, in ms. One left a while doesn't carry on by itself. */
  started: number;
  /** For opening: the invite and the username as kept. */
  invite?: string;
  username?: string;
  /** For returning: the welcome-back link's code, kept until the entry goes, so a lost answer asks again with it. */
  link?: string;
  /** `POST /accounts` or `POST /welcome-back` has gone out at least once, so an account may be open, or the link spent, even with no answer. */
  asked?: boolean;
  /** Whose the device is, once the network has said. */
  account?: Account;
  /** The network key, kept before the join is sent, so a lost answer asks again with the same one. */
  network?: Key;
  /** The join went through, and the identity is kept. */
  joined?: boolean;
}

const ENTRY = "entry";

/** What a flow needs: the network, where to keep things, what this browser calls itself, and how to wait. */
export interface Door {
  api: Api;
  store: Store;
  host: string;
  /** What this browser calls itself, "Chrome on Mac", sent with its join as `name`. */
  name: string;
  /** Waits between tries after a 429. Tests pass one that doesn't. */
  wait?: (ms: number) => Promise<void>;
  /** Told what's happening while it waits, for the screen. */
  busy?: (line: string) => void;
}

/** The entry this computer kept for this network, if one is unfinished. */
export async function keptEntry(store: Store, host: string): Promise<Entry | undefined> {
  const entry = await store.get<Entry>(ENTRY).catch(() => undefined);
  return entry?.host === host ? entry : undefined;
}

const keep = (door: Door, entry: Entry) => door.store.set(ENTRY, entry);
export const dropEntry = (store: Store) => store.delete(ENTRY).catch(() => undefined);

/**
 * Runs `work` while no other tab of this app runs an entry: tabs share the one kept entry. A browser
 * without Web Locks just runs it.
 */
export async function oneTab<T>(work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks?.request) return work();
  return locks.request("fatline-entry", () => work()) as Promise<T>;
}

/** Starts opening an account: the device key is made and kept, with the invite and the name, before anything is sent. */
export async function beginOpening(door: Door, invite: string, typed: string, now = Date.now()): Promise<Entry> {
  const entry: Entry = { host: door.host, kind: "opening", device: await newKey(), started: now, invite, username: usernameKey(typed) };
  await keep(door, entry);
  return entry;
}

/** Keeps a device a passkey just let in, with whose it is, before it joins, so a failed join never asks for the passkey again. */
export async function beginEntering(door: Door, account: Account, device: Key, now = Date.now()): Promise<Entry> {
  const entry: Entry = { host: door.host, kind: "entering", device, account, started: now };
  await keep(door, entry);
  return entry;
}

/**
 * Starts opening a welcome-back link: the device key is made and kept, with the link's code, before
 * anything is sent, so a lost answer asks again with the same key, which the network answers the same.
 */
export async function beginReturning(door: Door, link: string, now = Date.now()): Promise<Entry> {
  const entry: Entry = { host: door.host, kind: "returning", device: await newKey(), started: now, link };
  await keep(door, entry);
  return entry;
}

/** How long an entry carries on by itself on a visit; past that, the screen asks first. */
export const ON_ITS_OWN_MS = 15 * 60_000;

/** How long a passkey sign-in that stopped partway is kept: past a day it's dropped, which costs its member only another prompt. */
export const SIGN_IN_KEPT_MS = 24 * 60 * 60_000;

/**
 * Whether a kept entry found on a visit carries on by itself (`run`), the screen asks "Finish …?"
 * first (`ask`), or it's dropped unasked (`drop`). One begun over 15 minutes ago asks, and so does any
 * sign-in, with a passkey or a welcome-back link, which someone else may have left on a shared
 * computer; a sign-in left over a day goes, so nobody at that computer can finish it later (a link is
 * good for a day anyway). An account being opened is never dropped: its key may be its only way in.
 */
export const onVisit = (entry: Entry, now = Date.now()): "run" | "ask" | "drop" =>
  entry.kind !== "opening" ? (now - entry.started > SIGN_IN_KEPT_MS ? "drop" : "ask") : now - entry.started > ON_ITS_OWN_MS ? "ask" : "run";

/** The question for an entry that waits: "Finish opening @ada?", "Finish signing in as @ada?", or before a link has said whose it is, "Finish signing in?". */
export const finishQuestion = (entry: Entry) =>
  entry.kind === "opening" ? `Finish opening @${entry.username ?? entry.account?.username ?? ""}?` : entry.account ? `Finish signing in as @${entry.account.username}?` : "Finish signing in?";

/**
 * Whether starting over might cost a way in, so Start Over asks first: an account that may already be
 * open, which would be left with none, or a welcome-back link that may already be spent.
 */
export const mayHaveAccount = (entry: Entry) => entry.kind !== "entering" && (!!entry.asked || !!entry.account);

/** What Start Over asks when an account may already be open. */
export const START_OVER_WARNING = "Your account may already be open. Starting over leaves it without a way in.";
/** What it asks when a welcome-back link may already be spent. */
export const START_OVER_LINK_WARNING = "Your link may already be used. Starting over means asking for a new one.";

/** What Start Over asks first for this entry, or null when it needn't. */
export const startOverWarning = (entry: Entry) => (mayHaveAccount(entry) ? (entry.kind === "returning" ? START_OVER_LINK_WARNING : START_OVER_WARNING) : null);

/** What the screen says while it waits out a 429. */
export const BUSY = "Lots of sign-ins from this address. Trying again in a moment.";
/** How long to wait after each 429 before trying again, in ms. The network allows about 10 a minute an address. */
export const BACKOFF = [3_000, 6_000, 12_000, 20_000, 30_000];
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function patiently<T>(door: Door, work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 429) || attempt >= BACKOFF.length) throw error;
      door.busy?.(BUSY);
      await (door.wait ?? sleep)(BACKOFF[attempt]!);
    }
  }
}

/**
 * The network said no in a way trying again won't change, and the entry is dropped. `to` is where the
 * screen goes: the join form (nothing was opened: the name or the invite), the sign-in screen (this
 * device can't get in, and has nothing to save), or `refused` (the network turned it away).
 */
export class EntryRefused extends Error {
  readonly to: "join" | "signin" | "refused";

  constructor(message: string, to: EntryRefused["to"]) {
    super(message);
    this.to = to;
  }
}

/** A network code, so only the network's own answers count: a page in front of it has none. */
const code = (error: unknown) => (error instanceof ApiError ? error.code : "");

/** The network's answers to `POST /welcome-back` that show the link let nothing in, and never will: used, ended, a day old, or no link. */
const LINK_GONE = new Set(["link-used", "not-found"]);

/** The network's answers to `POST /accounts` that show no account was opened for this key, and never will be. */
const NOTHING_OPENED = new Set([
  "username-empty", "username-too-long", "username-characters", "username-hyphen", "username-reserved", "username-taken",
  "not-found", "invite-used", "invite-expired", "invite-for-someone-else",
]);

/** A join or a session the network refuses for good: the device was signed out, or is unknown here. */
const signedOut = (error: unknown) =>
  error instanceof ApiError && error.code === "signed-out" && /isn't signed in to that account|doesn't know that device/.test(error.message);
/** The network has no such network key, or a used one: a new one, joined again, gets past it. */
const newNetworkKey = (error: unknown) => error instanceof ApiError && error.code === "signed-out" && /new network key|know that key/.test(error.message);

/** What the screen says when a device can't get in any more. */
const DEVICE_GONE = "This browser was signed out of that account. Sign in again.";

/**
 * Runs an entry's steps from where they stopped. Throws EntryRefused when it's over, having dropped the
 * entry; anything else (offline, a page in front of the network, a clock that's off) leaves the entry
 * as it is, to try again. On "approved" or "pending" the session or the wait is kept and the entry dropped.
 */
export async function finish(door: Door, entry: Entry): Promise<{ identity: Identity; standing: Standing }> {
  const { api, host, store } = door;
  const over = async (message: string, to: EntryRefused["to"]) => {
    await dropEntry(store);
    return new EntryRefused(message, to);
  };
  if (entry.kind === "opening" && !entry.account) {
    if (!entry.asked) {
      entry.asked = true;
      await keep(door, entry);
    }
    try {
      entry.account = await patiently(door, () => openAccount(api, host, entry.invite!, entry.username!, entry.device));
    } catch (error) {
      if (NOTHING_OPENED.has(code(error))) throw await over((error as ApiError).message, "join");
      if (code(error) === "refused") throw await over((error as ApiError).message, "refused");
      // The key is a member's already, or was signed out: whatever it opened can't be reached with it.
      if (code(error) === "device-known") throw await over("Something went wrong with this browser's key. Join again.", "join");
      throw error;
    }
    await keep(door, entry);
  }
  if (entry.kind === "returning" && !entry.account) {
    if (!entry.asked) {
      entry.asked = true;
      await keep(door, entry);
    }
    try {
      entry.account = await patiently(door, () => openWelcomeBack(api, host, entry.link!, entry.device));
    } catch (error) {
      if (LINK_GONE.has(code(error))) throw await over((error as ApiError).message, "signin");
      // The key is someone else's, or was signed out after the link let it in: the link can't be finished with it.
      if (code(error) === "device-known") throw await over("Something went wrong with this browser's key. Ask for a new link.", "signin");
      throw error;
    }
    await keep(door, entry);
  }
  const fid = entry.account!.fid;
  for (let tries = 0; ; tries++) {
    if (!entry.network) {
      entry.network = await newKey();
      await keep(door, entry);
    }
    const identity: Identity = { fid, host, network: entry.network, device: entry.device };
    if (!entry.joined) {
      try {
        await patiently(door, () => joinWithDevice(api, host, fid, entry.device, { network: entry.network, name: door.name }));
      } catch (error) {
        if (code(error) === "refused") throw await over((error as ApiError).message, "refused");
        if (signedOut(error)) throw await over(DEVICE_GONE, "signin");
        if (newNetworkKey(error) && tries === 0) {
          entry.network = undefined;
          continue;
        }
        throw error;
      }
      entry.joined = true;
      await store.set("identity", identity);
      await keep(door, entry);
    }
    let standing: Standing;
    try {
      standing = await patiently(door, () => openSession(api, store, identity));
    } catch (error) {
      // The network lost the key the join made: a new one, joined again, once.
      if (newNetworkKey(error) && tries === 0) {
        entry.network = undefined;
        entry.joined = false;
        await store.delete("identity").catch(() => undefined);
        continue;
      }
      throw error;
    }
    if (standing === "refused") throw await over("The network refused this browser.", "refused");
    await dropEntry(store);
    return { identity, standing };
  }
}

/** One line for an error that leaves the entry to try again. */
export function entryWords(error: unknown): string {
  if (error instanceof Offline) return "You're offline. Try again when you're back.";
  if (error instanceof ApiError && error.status === 429) return "Lots of sign-ins from this address. Try again in a minute.";
  if (error instanceof ApiError && error.code) return error.message;
  if (error instanceof ApiError) return "The network didn't answer as it should. Try again.";
  return "Something went wrong. Try again.";
}

/**
 * A browser whose network key the network no longer takes, but which holds a device key of its own:
 * a new network key, joined and signed in (`rejoined`). `refused` only when the network itself says
 * the device is done (signed out, refused); anything else (offline, a 429, a page in front of the
 * network) is `unreachable`, and the keys are kept to try again.
 */
export async function recover(door: Door, identity: Identity): Promise<{ result: "rejoined"; identity: Identity } | { result: "refused" | "unreachable" }> {
  const device = identity.device;
  if (!device) return { result: "refused" };
  try {
    const { identity: joined, status } = await joinWithDevice(door.api, door.host, identity.fid, device, { name: door.name });
    if (status === "refused") return { result: "refused" };
    const standing = await openSession(door.api, door.store, joined);
    if (standing === "refused") return { result: "refused" };
    await door.store.set("identity", joined);
    return standing === "approved" ? { result: "rejoined", identity: joined } : { result: "unreachable" };
  } catch (error) {
    return code(error) === "refused" || signedOut(error) ? { result: "refused" } : { result: "unreachable" };
  }
}
