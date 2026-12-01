import type { ActivityPage, FatlineUpdate, Member, MyKey, NetworkInfo, Passkey, PasskeyMakeOptions, Post, ProfileChange, Session, Thread, ThreadsPage, UpdatesPage, UploadedImage } from "../../src/protocol/api.ts";
import { toHex } from "../../src/protocol/protobuf.ts";
import { FIRST_MEMBER_NUMBER } from "../../src/protocol/approvals.ts";
import type { SignInStart } from "./lib/account.ts";
import { Api, ApiError, Offline } from "./lib/api.ts";
import { newKey } from "./lib/keys.ts";
import type { Key } from "./lib/keys.ts";
import { conversationOf } from "./lib/feed.ts";
import { askLink, linkURL } from "./lib/link.ts";
import { Outbox } from "./lib/outbox.ts";
import { checkName } from "./lib/names.ts";
import type { NameCheck } from "./lib/names.ts";
import { due, returns, TICK_MS } from "./lib/pace.ts";
import type { Pending } from "./lib/outbox.ts";
import type { Picture } from "./lib/write.ts";
import { browserName, openSession } from "./lib/signin.ts";
import type { Identity } from "./lib/signin.ts";
import { browserStore, memoryStore } from "./lib/store.ts";
import type { Store } from "./lib/store.ts";

/** What an invite's link says before anyone signs in (GET /invites/{code}). */
export interface InvitePreview {
  code: string;
  name: string;
  invitedBy: string | null;
  /** The invite can open an account here (ACCOUNTS=on), and the ticket to ask about usernames with. */
  accounts: boolean;
  ticket: string | null;
}

/** Everything the screens show. One object, replaced on each change, so a screen is a function of it. */
export interface State {
  /** loading: reading what's kept. out: no keys here. ended: signed out from elsewhere. left: this person just left. in: reading the network. */
  phase: "loading" | "out" | "pending" | "refused" | "ended" | "left" | "in" | "finishing" | "passkey" | "ask";
  path: string;
  fid: number;
  network: NetworkInfo | null;
  members: Member[];
  feed: ThreadsPage | null;
  activity: ActivityPage | null;
  /** The post open beside the tab, and for a reply, its conversation's thread, for what it answers. */
  thread: { hash: string; data: Thread | null; gone: boolean; conversation: Thread | null } | null;
  keys: MyKey[] | null;
  invite: InvitePreview | null;
  /** An invite link's answer: still coming, read, or why it couldn't be (no connection, too many asks, anything else). */
  inviteState: "loading" | "ready" | "offline" | "busy" | "failed";
  /**
   * Finishing: an account being opened, a device a passkey let in, or a session for kept keys, from the
   * step that stopped. `working` while it runs; `line` says what's happening or what went wrong.
   */
  finishing: { kind: "opening" | "entering" | "returning" | "session"; working: boolean; line: string } | null;
  /** A kept entry that waits to be asked about: "Finish opening @ada?", and whether Start Over warns. */
  asking: { question: string; warn: boolean } | null;
  /** Why the last sign-in ended on the sign-in screen, said there once. */
  signInProblem: string;
  /** Whether the passkey list in `passkeys` failed to be read again, so it may be old. */
  passkeysStale: boolean;
  /** Why the network wouldn't open the account the join form last asked for, with the name it asked for. */
  joinProblem: { username: string; message: string } | null;
  offline: boolean;
  /** A sign-in in flight, and what went wrong with the last one. */
  /** Unix seconds, moved along each minute so "4m" stays true. */
  now: number;
  /** The pictures open in the viewer, and which one. */
  viewer: { pictures: { src: string; width: number; height: number }[]; index: number; caption: { name: string; text: string } } | null;
  /** What this browser signed and the network hasn't shown back yet: drawn at once, sent when it can be. */
  pending: Pending[];
  /** The sign-in screen's code: the link it holds and when it was made, in Unix seconds. */
  link: { url: string; made: number } | null;
  /** One line about the last thing that went wrong, or "Saved", shown for a few seconds. */
  notice: string;
  /** When Activity was last looked at, in Unix seconds: what's newer is New. */
  seenAt: number;
  /** What's new in the Fatline apps (GET /updates), newest first. */
  updates: FatlineUpdate[] | null;
  /** When Activity or What's New was last looked at, in Unix seconds: updates posted since are New. */
  updatesSeenAt: number;
  /** The network this person just left, by name, for the screen that says so. */
  left: string;
  /** The network keeps accounts of its own (GET /api/v1/ says `accounts`), so passkeys work here. */
  accounts: boolean;
  /** The member's passkeys, once Settings has read them. */
  passkeys: Passkey[] | null;
}

const seconds = () => Math.floor(Date.now() / 1000);

export let state: State = {
  phase: "loading", path: location.pathname, fid: 0, network: null, members: [], feed: null, activity: null, thread: null, keys: null,
  invite: null, offline: false, now: seconds(), viewer: null, pending: [], notice: "", seenAt: seconds(), link: null, left: "",
  updates: null, updatesSeenAt: seconds(), accounts: false, passkeys: null, inviteState: "ready", finishing: null, joinProblem: null, asking: null, signInProblem: "", passkeysStale: false,
};

const listeners = new Set<() => void>();
export const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));
export function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

let store: Store;
try {
  store = browserStore();
} catch {
  store = memoryStore();
}
const api = new Api(store);
const outbox = new Outbox(store, api);
let identity: Identity | undefined;

const FEED = "/feed?threads=1";
/** With the browsers signed in to this account lately, each a line among the rest. */
const ACTIVITY = "/activity?likes=1&quotes=1&browsers=1&joins=1&storyreplies=1";

export const memberOf = (fid: number) => state.members.find((member) => member.fid === fid);
/**
 * FID 0, which no account can have: the network's own `feedback`, which likes a post saved as feedback
 * and replies once its fix is out. It's no member, so it has no card, and nothing of it is signed.
 */
export const FEEDBACK_FID = 0;
/** A member's username, `feedback`, or what to call someone who isn't one any more. */
export const nameOf = (fid: number) => (fid === FEEDBACK_FID ? "feedback" : (memberOf(fid)?.username ?? "someone"));
export const ownKey = () => (identity ? toHex(identity.network.publicKey) : "");

/**
 * What an address shows. The middle column is the tab: Home, Activity (`/activity`), Members, or
 * Settings. The right one is what's open in it: a post (`/p/<hash>` from Home, `/activity/p/<hash>`
 * from Activity), a member (`/members/<fid>`), or from Settings your profile, Browsers, or the question
 * before leaving, and from Activity or Settings, What's New (`/activity/updates`, `/settings/updates`).
 * An invite's link is `/i/<code>`. A welcome-back link's page sends its code to `/welcome-back#<code>`.
 */
export const route = (path: string) => ({
  post: /^\/(?:activity\/)?p\/(0x[0-9a-fA-F]{40})$/.exec(path)?.[1]?.toLowerCase() ?? null,
  invite: /^\/i\/([A-Za-z0-9\-._~]{1,128})$/.exec(path)?.[1] ?? null,
  member: Number(/^\/members\/(\d{1,16})$/.exec(path)?.[1] ?? 0) || null,
  main: path.startsWith("/activity") ? ("activity" as const) : path.startsWith("/members") ? ("members" as const) : path.startsWith("/settings") ? ("settings" as const) : ("home" as const),
  browsers: path === "/settings/browsers",
  passkeys: path === "/settings/passkeys",
  profile: path === "/settings/profile",
  leave: path === "/settings/leave",
  updates: path === "/activity/updates" || path === "/settings/updates",
  back: path === "/welcome-back",
});

/** A post opened beside the tab it's in, so Activity stays Activity. */
export const postHref = (hash: string) => (route(state.path).main === "activity" ? `/activity/p/${hash}` : `/p/${hash}`);

/** Where closing what's open on the right goes: back to the tab alone. */
export const tabHref = () => ({ home: "/", activity: "/activity", members: "/members", settings: "/settings" })[route(state.path).main];

export function navigate(path: string) {
  if (path !== state.path) history.pushState(null, "", path);
  moved(path);
}

/**
 * Leaving Activity means it's been looked at: what was New there is Earlier next time, and the count goes.
 * Leaving What's New reads the updates the same way.
 */
function moved(path: string) {
  const leaving = route(state.path).main === "activity" && route(path).main !== "activity";
  const leavingUpdates = route(state.path).updates && !route(path).updates;
  set({ path });
  if (leaving && state.phase === "in") looked();
  else if (leavingUpdates && state.phase === "in") lookedAtUpdates();
  void opened();
}

/** Reads what the address needs beyond the three columns: a post's replies, or the member's keys. */
async function opened() {
  const { post, browsers, passkeys } = route(state.path);
  if (state.phase !== "in") return;
  if (post) await openThread(post);
  else if (state.thread) set({ thread: null });
  // With the passkeys too, so signing this browser out can ask first when it's the only way in.
  if (browsers) await Promise.all([guarded(async () => set({ keys: (await reading<{ keys: MyKey[] }>("/me/keys")).keys })), readPasskeys()]);
  if (passkeys) {
    void readyNewPasskey();
    await readPasskeys();
  }
}

/** Changes the open post's pane, if `hash` is still what's open. */
function setThread(hash: string, patch: Partial<NonNullable<State["thread"]>>) {
  if (state.thread?.hash === hash) set({ thread: { ...state.thread, ...patch } });
}

async function openThread(hash: string) {
  const opening = state.thread?.hash !== hash;
  if (opening) {
    // The post is already on screen, in the feed, Activity or the pane, so the pane opens with it in the
    // same turn as the click, and a reply with what it answers when that's on screen too. Its replies
    // follow: what this computer kept, then what the network says.
    const shown = onScreen().find((post) => post.hash === hash);
    set({ thread: { hash, data: shown ? { post: shown, replies: [] } : null, gone: false, conversation: shown ? seenConversation(shown) : null } });
    const kept = await api.kept<Thread>(`/posts/${hash}`);
    if (kept) setThread(hash, { data: kept });
  }
  // A reply shows what it answers above it, from its conversation's thread, read beside its own.
  const known = conversationOf(state.thread?.data?.post);
  await Promise.all([
    guarded(async () => {
      try {
        setThread(hash, { data: await reading<Thread>(`/posts/${hash}`) });
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404) throw error;
        setThread(hash, { data: null, gone: true });
      }
    }),
    known ? readConversation(hash, known, opening) : null,
  ]);
  const top = state.thread?.hash === hash ? conversationOf(state.thread.data?.post) : null;
  if (top && top !== known) await readConversation(hash, top, opening);
}

/**
 * The thread of `top`, a reply's conversation, for the pane open on `hash`: on opening, what this
 * computer kept, when it has what the reply answers and the screen didn't; then the network's.
 */
async function readConversation(hash: string, top: string, opening: boolean) {
  if (opening) {
    const kept = await api.kept<Thread>(`/posts/${top}`);
    const post = state.thread?.hash === hash ? state.thread.data?.post : undefined;
    if (kept && post && !answers(state.thread?.conversation, post) && answers(kept, post)) setThread(hash, { conversation: kept });
  }
  // The reply still shows if its conversation's post can't be read: only what it answers is missing.
  await guarded(async () => {
    try {
      setThread(hash, { conversation: await reading<Thread>(`/posts/${top}`) });
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
    }
  });
}

/** Whether `conversation` has the post `post` answers, so what's above it draws whole, not a row at a time. */
const answers = (conversation: Thread | null | undefined, post: Post) =>
  !!conversation && (conversation.post.hash === post.parent || conversation.replies.some((reply) => reply.hash === post.parent));

/** Every post this browser has on screen, once each: in the feed, in Activity, in the pane, and what Activity's replies answer. */
function onScreen(): Post[] {
  const posts = [
    ...(state.feed?.items.flatMap((item) => [item.post, ...item.replies]) ?? []),
    ...(state.activity?.items.map((item) => item.post) ?? []),
    ...(state.thread?.data ? [state.thread.data.post, ...state.thread.data.replies] : []),
    ...(state.thread?.conversation ? [state.thread.conversation.post, ...state.thread.conversation.replies] : []),
    // Last, since Activity sends these with only their pictures, so a whole copy wins.
    ...(state.activity?.items.flatMap((item) => (item.parent ? [item.parent] : [])) ?? []),
  ];
  const seen = new Set<string>();
  return posts.filter((post) => !seen.has(post.hash) && seen.add(post.hash));
}

/** A reply's conversation as far as it's on screen, when that has what the reply answers: drawn before its thread is read. */
function seenConversation(post: Post): Thread | null {
  const top = conversationOf(post);
  if (!top) return null;
  const posts = onScreen();
  const root = posts.find((each) => each.hash === top);
  const conversation = root ? { post: root, replies: posts.filter((each) => conversationOf(each) === top) } : null;
  return answers(conversation, post) ? conversation : null;
}

/** A read, which also says whether the network answered: the kept answer, with no connection, shows "Offline". */
async function reading<T>(path: string): Promise<T> {
  const { data, live } = await api.read<T>(path);
  if (state.offline === live) set({ offline: !live });
  return data;
}

/**
 * Runs a read. A session that ended is opened again with this browser's key, once, and the read tried
 * again; a key the network no longer takes ends here, on the signed-out screen. Offline is only noted.
 */
async function guarded(work: () => Promise<void>, again = true): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (error instanceof Offline) return set({ offline: true });
    if (error instanceof ApiError && error.status === 401 && identity && again) {
      const standing = await reopen();
      if (standing === "approved") return guarded(work, false);
      if (standing === "unreachable") return set({ offline: true });
      return standing === "pending" ? set({ phase: "pending" }) : ended();
    }
    // Only the network's own refusal ends the keys. Any other 403, such as a page put in front of the
    // network, leaves them, since ending them means signing in from scratch.
    if (error instanceof ApiError && error.status === 403 && error.code === "refused") return ended();
    console.error(error);
  }
}

/**
 * Signs in again with this browser's key. A network that no longer knows the key has signed it out,
 * the same as one that refuses it. Anything else that goes wrong (no connection, a clock that's off)
 * leaves the keys alone, since ending them means scanning a code again.
 */
async function reopen(): Promise<"approved" | "pending" | "refused" | "unreachable"> {
  try {
    return await openSession(api, store, identity!);
  } catch (error) {
    return error instanceof ApiError && error.status === 401 && /know that key/.test(error.message) ? "refused" : "unreachable";
  }
}

/** The service worker keeps each picture it has shown, by its ID (sw.ts). They go when the keys do. */
async function forgetPictures() {
  if (typeof caches === "undefined") return;
  for (const name of await caches.keys().catch(() => [] as string[])) {
    if (name.startsWith("fatline-pictures-")) await caches.delete(name).catch(() => false);
  }
}

/** Forgets this browser's keys and everything it kept: what's stored, and the pictures. */
async function forget() {
  // Another tab may have signed in again since this one loaded. Those keys aren't this tab's to
  // clear, so it starts over and finds them.
  const kept = await store.get<Identity>("identity").catch(() => undefined);
  if (kept && identity && toHex(kept.network.publicKey) !== ownKey()) return void location.reload();
  await store.clear();
  // Whether the network keeps accounts isn't anyone's: the sign-in screen still offers a passkey.
  await store.set("accounts", state.accounts).catch(() => undefined);
  await forgetPictures();
  identity = undefined;
  api.token = undefined;
  document.title = "Fatline";
  set({ pending: [] });
}

/**
 * The network stopped taking this browser's key: what was kept goes, and the screen says so. A browser
 * with a device key of its own first tries a new network key with it, since only the network key may
 * have been ended (it was past the most a member keeps). It forgets only when the network itself says
 * the device is done; with no connection, or a page in front of the network, it keeps the keys and
 * shows Finishing with Try Again.
 */
async function ended() {
  if (identity?.device) {
    const recovered = await recovering();
    if (recovered === "rejoined") return;
    if (recovered === "unreachable") return set({ phase: "finishing", finishing: { kind: "session", working: false, line: "Couldn't reach the network. Try again." } });
  }
  await forget();
  set({ phase: "ended", network: null, members: [], feed: null, activity: null, thread: null, keys: null, passkeys: null });
}

/** A new network key for this browser's device key (entry.ts, `recover`). On "rejoined" the app reads again. */
function recovering(): Promise<"rejoined" | "refused" | "unreachable"> {
  // One at a time: the columns' reads fail side by side, and each would otherwise join and sign in again.
  recovery ??= recoverOnce().finally(() => (recovery = undefined));
  return recovery;
}
let recovery: Promise<"rejoined" | "refused" | "unreachable"> | undefined;

async function recoverOnce(): Promise<"rejoined" | "refused" | "unreachable"> {
  if (!identity) return "refused";
  try {
    const lib = await joining();
    const recovered = await lib.recover(door(), identity);
    if (recovered.result !== "rejoined") return recovered.result;
    identity = recovered.identity;
    if (state.phase !== "in") set({ phase: "in", fid: identity.fid, finishing: null });
    void refresh();
    return "rejoined";
  } catch {
    return "unreachable";
  }
}

/** Asks the network for everything the three columns show, side by side. Each answer lands as it comes. */
export async function refresh() {
  if (state.phase !== "in") return;
  await Promise.all([
    guarded(async () => {
      const network = await reading<NetworkInfo>("/network");
      set({ network, fid: network.you.fid });
      document.title = network.name;
    }),
    guarded(async () => set({ members: (await reading<{ members: Member[] }>("/members")).members })),
    guarded(async () => set({ feed: await reading<ThreadsPage>(FEED) })),
    guarded(async () => set({ activity: await reading<ActivityPage>(ACTIVITY) })),
    guarded(async () => set({ updates: (await reading<UpdatesPage>("/updates")).updates })),
  ]);
  await opened();
  void noteSeen();
  // Back online with something waiting: it goes now.
  if (!state.offline && state.pending.some((each) => !each.sent)) void deliver();
}

/**
 * Tells the network the newest post this member has had on screen, so their other devices' summaries
 * leave it out (docs/NETWORK.md, Notifications). Only when it moved, and only while the tab shows.
 */
async function noteSeen() {
  if (state.offline || document.visibilityState !== "visible" || !state.feed) return;
  const newest = Math.max(0, ...state.feed.items.flatMap((item) => [item.post.time, ...item.replies.map((reply) => reply.time)]));
  if (newest <= ((await store.get<number>("toldSeen")) ?? 0)) return;
  await store.set("toldSeen", newest);
  await api.request("PUT", "/me/seen", { time: newest }).catch(() => undefined);
}

/** Signs something, draws it at once, keeps it until the network has it, and tries to send it now. */
async function write(make: (lib: typeof import("./lib/write.ts"), me: Identity) => Promise<Pending>): Promise<boolean> {
  if (!identity) return false;
  try {
    const pending = await make(await import("./lib/write.ts"), identity);
    set({ pending: await outbox.add(pending) });
  } catch (error) {
    set({ notice: error instanceof Error ? error.message : "That couldn't be signed." });
    return false;
  }
  void deliver();
  return true;
}

/** Loads the signing code ahead of the first post, when the composer is first used. */
export const readyToWrite = () => void import("./lib/write.ts").catch(() => undefined);

/** Sends what's waiting. After anything went or was refused, reads again, then forgets what the read now shows. */
function deliver() {
  return guarded(async () => {
    const flushed = await outbox.flush();
    if (flushed.offline) set({ offline: true });
    if (!flushed.changed) return;
    set({ pending: await outbox.list(), ...(flushed.refused.length ? { notice: flushed.refused[0]! } : {}) });
    await refresh();
    set({ pending: await outbox.settle() });
  });
}

/** A post, or a reply when `parent` is given. */
export const post = (text: string, pictures: Picture[], parent?: Post) =>
  write((lib, me) => lib.composePost(me.fid, me.network, { text, pictures, parent }, state.members));

/** Likes a post, or takes the like back. */
export const toggleLike = (liked: Post) => write((lib, me) => lib.composeLike(me.fid, me.network, liked, !liked.liked));

/** Deletes one of this member's own posts. */
export const remove = (mine: Post) => write((lib, me) => lib.composeRemoval(me.fid, me.network, mine));

/** Whether a post is one of this browser's that hasn't reached the network yet. */
export const waiting = (hash: string) => state.pending.some((each) => each.id === hash && !each.sent);

/** Sends a picture to this network. Needs a connection: a picture isn't kept to send later. */
async function sendPicture(file: File): Promise<UploadedImage> {
  if (!["image/jpeg", "image/png", "image/gif"].includes(file.type)) throw new Error("Use a JPEG, PNG, or GIF.");
  if (file.size > 10 * 1024 * 1024) throw new Error("That picture is over 10 MB.");
  try {
    return (await api.request<UploadedImage>("POST", "/media", file, { "content-type": file.type })).data;
  } catch (error) {
    throw error instanceof Offline ? new Error("Pictures need a connection. Try again when you're back online.") : error;
  }
}

/** Uploads a picture to this network, for a post being written. */
export async function upload(file: File): Promise<Picture> {
  const data = await sendPicture(file);
  return { url: data.url, width: data.width, height: data.height, preview: URL.createObjectURL(file) };
}

/** A picture that moves is sent whole to everyone who sees it, so the network takes 1 MB at most (MAX_AVATAR_GIF_BYTES). */
const MAX_MOVING_PICTURE = 1024 * 1024;

/** Changes this member's profile here, and draws the network's answer everywhere they show. Needs a connection. */
async function changeProfile(change: ProfileChange) {
  try {
    const { data: you } = await api.request<Member>("PATCH", "/me", change);
    set({
      ...(state.network ? { network: { ...state.network, you } } : {}),
      members: state.members.map((member) => (member.fid === you.fid ? { ...you, muted: member.muted } : member)),
    });
  } catch (error) {
    throw error instanceof Offline ? new Error("Your profile needs a connection. Try again when you're back online.") : error;
  }
  // Their picture is beside every post of theirs, and what's kept on this computer should say the same.
  void refresh();
}

/** Keeps a new name and bio. Throws with the network's reason when it refuses. */
export const saveProfile = (displayName: string, bio: string) => changeProfile({ displayName, bio });

/** A new picture, at once, or with no file back to the one from Farcaster. Throws with the reason when it can't be used. */
export async function setPicture(file: File | null) {
  if (!file) return changeProfile({ avatar: "farcaster" });
  if (file.type === "image/gif" && file.size > MAX_MOVING_PICTURE) throw new Error("A GIF for your picture can be at most 1 MB. Choose a smaller one, or a picture that doesn't move.");
  await changeProfile({ avatar: (await sendPicture(file)).id });
}

/** Mutes someone, or takes it back, then reads again, since their posts leave or return everywhere. */
export async function mute(fid: number, on: boolean) {
  try {
    await api.request(on ? "PUT" : "DELETE", `/mutes/${fid}`);
    await refresh();
  } catch (error) {
    set({ notice: error instanceof Error ? error.message : "That didn't go through." });
  }
}

/** A draft, kept on this computer as it's typed: the feed's, or a reply's by the post it answers. */
export const loadDraft = (key: string) => store.get<string>(`draft:${key}`).then((text) => text ?? "", () => "");
export const saveDraft = (key: string, text: string) => void (text ? store.set(`draft:${key}`, text) : store.delete(`draft:${key}`)).catch(() => undefined);

/** Activity has been looked at up to now: what arrives after this is New. Its Fatline row is read with it, as on the iPhone. */
function looked() {
  const now = seconds();
  void store.set("seenAt", now).catch(() => undefined);
  set({ seenAt: now });
  lookedAtUpdates();
}

/**
 * What's New, or Activity's Fatline row, has been looked at: the updates on screen are read. Up to the
 * newest of them, not up to now, since the network keeps fatline.tech's list a minute, and one posted in
 * that minute hasn't been on screen yet.
 */
function lookedAtUpdates() {
  const read = Math.max(state.updatesSeenAt, ...(state.updates ?? []).map((update) => update.posted));
  if (read === state.updatesSeenAt) return;
  void store.set("updatesSeenAt", read).catch(() => undefined);
  set({ updatesSeenAt: read });
}

/** Starts the app: what this computer kept goes on screen before the network is asked anything. */
export async function boot() {
  addEventListener("popstate", () => moved(location.pathname));
  addEventListener("online", () => void refresh());
  // Hiding the tab while Activity shows counts as having looked at it, as leaving Activity does.
  // Each minute while the tab shows and the app was used in the last five; left alone, every five
  // (lib/pace.ts). Showing the tab, or the first key, click or scroll after that, checks at once.
  let usedAt = Date.now();
  let checkedAt = 0;
  const check = () => {
    checkedAt = Date.now();
    set({ now: seconds() });
    void refresh();
  };
  const used = () => {
    const back = returns(Date.now(), usedAt);
    usedAt = Date.now();
    if (back && document.visibilityState === "visible") check();
  };
  for (const type of ["pointerdown", "pointermove", "keydown", "wheel", "scroll"]) addEventListener(type, used, { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") return (usedAt = Date.now()), check();
    if (state.phase !== "in") return;
    if (route(state.path).main === "activity") looked();
    else if (route(state.path).updates) lookedAtUpdates();
  });
  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    // The ages on screen still move each minute.
    if (due(Date.now(), usedAt, checkedAt)) check();
    else set({ now: seconds() });
  }, TICK_MS);

  identity = await store.get<Identity>("identity").catch(() => undefined);
  let session = await store.get<Session>("session").catch(() => undefined);
  accountsRead = readAccounts();
  const invite = route(state.path).invite;
  // A welcome-back link: it signs this browser in, unless it's already in.
  if (route(state.path).back) {
    if (await welcomeBack(takeBackCode())) return;
    // Checking the keys kept here may have opened a new session.
    session = await store.get<Session>("session").catch(() => undefined);
  }
  // An account opened, or a device a passkey let in, that didn't get as far as a session: it carries on.
  const unfinished = await keptEntry();
  if (unfinished) {
    // One left a while, or any passkey sign-in, asks before carrying on: someone else may have left it.
    const lib = await joining();
    const visit = lib.onVisit(unfinished);
    if (visit === "ask") return set({ phase: "ask", asking: { question: lib.finishQuestion(unfinished), warn: lib.mayHaveAccount(unfinished) } });
    if (visit === "run") return void (await runEntry());
    // A passkey sign-in left over a day: it goes, with the device key it kept, and the first screen shows.
    await lib.oneTab(async () => void (await lib.dropEntry(store)));
    await forget();
  }
  if (!identity) {
    // Drawn at once: the invite's answer, and whether the network keeps accounts, change it as they arrive.
    // The invite's loading state is set first, so its link never shows the code to scan meanwhile.
    if (invite) void previewInvite(invite);
    set({ phase: "out" });
    return;
  }
  if (!session) return void (await resume());
  api.token = session.token;
  const [network, members, feed, activity, updates] = await Promise.all([
    api.kept<NetworkInfo>("/network"), api.kept<{ members: Member[] }>("/members"), api.kept<ThreadsPage>(FEED), api.kept<ActivityPage>(ACTIVITY), api.kept<UpdatesPage>("/updates"),
  ]);
  const seenAt = (await store.get<number>("seenAt").catch(() => undefined)) ?? seconds();
  if (network) document.title = network.name;
  set({
    phase: "in", fid: identity.fid, network: network ?? null, members: members?.members ?? [], feed: feed ?? null, activity: activity ?? null,
    pending: await outbox.list().catch(() => []), seenAt, updates: updates?.updates ?? null,
    // A browser from before updates counts from when Activity was last looked at, so what's posted since is New.
    updatesSeenAt: (await store.get<number>("updatesSeenAt").catch(() => undefined)) ?? seenAt,
  });
  if (invite) navigate("/");
  await refresh();
}

/** A welcome-back code: 43 base64url characters (welcomeback.ts). */
const BACK_CODE = /^[A-Za-z0-9_-]{43}$/;

/**
 * The code a welcome-back link's page sent here, after the # (links.ts, backPage), taken off the address
 * at once, so it's in no history and no address a page is reloaded from. "" when it isn't a code.
 */
function takeBackCode(): string {
  const code = location.hash.slice(1);
  history.replaceState(null, "", "/");
  set({ path: "/" });
  return BACK_CODE.test(code) ? code : "";
}

/**
 * A welcome-back link opened here (docs/NETWORK.md, Welcome-back links): the code is kept with a device
 * key this browser makes, then sent, and the device joins and signs in on the Finishing screen, then
 * the passkey step, as joining does. True when it took the screen; false when the visit goes on as it
 * would have: the link is spent only where it's needed.
 *
 * - Keys kept here that still work: the browser is already in, and goes in, saying the link wasn't used.
 *   Keys the network says are done (the admin signed this member out everywhere, say) are forgotten first.
 * - An account being opened here goes first, since its key may be its only way in.
 * - The same link clicked again carries on with what was kept for it. Any other sign-in kept here
 *   gives way to the link: it may be someone else's, left on a shared computer.
 */
async function welcomeBack(code: string): Promise<boolean> {
  if (!code) {
    if (!identity) set({ signInProblem: "This link isn't complete. Ask whoever sent it for a new one." });
    return false;
  }
  if (identity) {
    if (await stillIn()) {
      set({ notice: "You're already signed in here, so the link wasn't used." });
      return false;
    }
    await forget();
  }
  try {
    const lib = await joining();
    const begun = await lib.oneTab(async () => {
      const kept = await lib.keptEntry(store, location.host);
      if (kept?.kind === "opening") return false;
      if (kept?.kind === "returning" && kept.link === code) return true;
      if (kept) await lib.dropEntry(store);
      await lib.beginReturning(door(), code);
      return true;
    });
    if (!begun) return false;
  } catch (error) {
    set({ phase: "out", signInProblem: plainWords(error) });
    return true;
  }
  set({ finishing: { kind: "returning", working: true, line: "" } });
  await runEntry();
  return true;
}

/**
 * Whether the keys kept here still sign in. Only the network's own word that they're done says no; a
 * key of the browser's own first tries a new network key, as `ended` does. Offline, or anything else, counts as in.
 */
async function stillIn(): Promise<boolean> {
  if ((await reopen()) !== "refused") return true;
  if (!identity?.device) return false;
  try {
    const recovered = await (await joining()).recover(door(), identity);
    if (recovered.result === "rejoined") identity = recovered.identity;
    return recovered.result !== "refused";
  } catch {
    return true;
  }
}

/**
 * A browser with keys and no session: waiting for the admin, or back after its session was cleared.
 * One with a device key of its own that can't reach the network shows Finishing with Try Again, not
 * the admin's waiting screen, which is for a request.
 */
async function resume() {
  if (!identity) return;
  const standing = await reopen();
  if (standing === "approved") {
    set({ phase: "in", fid: identity.fid, offline: false });
    if (route(state.path).invite) navigate("/");
    return void (await refresh());
  }
  if (standing === "pending") return set({ phase: "pending", offline: false });
  if (standing === "unreachable") {
    if (identity.device) return set({ phase: "finishing", finishing: { kind: "session", working: false, line: "Couldn't reach the network. Try again." }, offline: true });
    return set({ phase: "pending", offline: true });
  }
  // A key of its own may still get in with a new network key: it's forgotten only when the network says so.
  if (identity.device) {
    const recovered = await recovering();
    if (recovered === "rejoined") return;
    if (recovered === "unreachable") return set({ phase: "finishing", finishing: { kind: "session", working: false, line: "Couldn't reach the network. Try again." } });
  }
  await forget();
  set({ phase: "refused" });
}

/** Asks again whether the admin has let this browser's person in. */
export const checkAgain = () => resume();

/** Reads an invite's answer for the join screen. A failure that isn't the invite's own (offline, 429) says so, with Try Again. */
export async function previewInvite(code: string) {
  set({ invite: null, inviteState: "loading" });
  try {
    const { data } = await api.request<{ name: string; invitedBy: string | null; accounts?: boolean; ticket?: string }>("GET", `/invites/${encodeURIComponent(code)}`);
    const accounts = data.accounts === true && typeof data.ticket === "string";
    set({ invite: { code, name: data.name, invitedBy: data.invitedBy, accounts, ticket: accounts ? data.ticket! : null }, inviteState: "ready" });
  } catch (error) {
    // A 404 is the invite's own answer (used, expired, no such code): today's join screen, as before.
    if (error instanceof ApiError && error.status === 404) return set({ invite: null, inviteState: "ready" });
    set({ invite: null, inviteState: error instanceof Offline ? "offline" : error instanceof ApiError && error.status === 429 ? "busy" : "failed" });
  }
}

/** Settled once the network has said whether it keeps accounts, or couldn't be asked. */
let accountsRead: Promise<void> = Promise.resolve();

/**
 * Whether this network keeps accounts of its own, so the sign-in screen offers a passkey and Settings
 * lists them. What this computer kept shows first, so a returning visitor sees it at once; the
 * network's answer follows. Kept apart from what signing out clears (`forget`).
 */
async function readAccounts() {
  const kept = await store.get<boolean>("accounts").catch(() => undefined);
  if (kept !== undefined && kept !== state.accounts) set({ accounts: kept });
  try {
    const { data } = await api.request<{ accounts?: boolean }>("GET", "/");
    const accounts = data?.accounts === true;
    if (accounts !== state.accounts) set({ accounts });
    await store.set("accounts", accounts).catch(() => undefined);
  } catch {
    // Offline, or an older network: what was kept stands.
  }
}

/**
 * Joining and passkeys, loaded only where they're used: on the join screen, the sign-in screen of a
 * network that keeps accounts, and Settings' Passkeys. Each screen loads it as it opens, so a click
 * goes straight to the browser's passkey prompt.
 */
const joining = () => Promise.all([import("./lib/account.ts"), import("./lib/passkey.ts"), import("./lib/entry.ts")]).then(([account, passkey, entry]) => ({ ...account, ...passkey, ...entry }));
export const readyToJoin = () => void joining().catch(() => undefined);
type Joining = Awaited<ReturnType<typeof joining>>;

/** Whether the username box's text is free here, with the invite's ticket. */
export const checkUsername = (typed: string): Promise<NameCheck> => checkName(api, typed, state.invite?.ticket ?? "");

/** Something that went wrong before the passkey code loaded, in plain words. */
function plainWords(error: unknown): string {
  if (error instanceof Offline) return "You're offline. Try again when you're back.";
  if (error instanceof ApiError) return error.message;
  return "Something went wrong. Try again.";
}

/** The flows' view of this page: the network, the store, what this browser calls itself, and the screen's line while it waits. */
const door = (): import("./lib/entry.ts").Door => ({
  api, store, host: location.host, name: browserName(navigator.userAgent),
  busy: (line) => state.finishing && set({ finishing: { ...state.finishing, line } }),
});

/** The unfinished entry this computer kept, if any. The flow's code loads only when there is one. */
async function keptEntry() {
  try {
    if (!(await store.get("entry"))) return undefined;
    return await (await joining()).keptEntry(store, location.host);
  } catch {
    return undefined;
  }
}

/**
 * Runs the kept entry from where it stopped, on the Finishing screen, one tab at a time: a tab that
 * waited for another reads the entry again, and finds it finished or gone. Once the session is kept, a
 * new account or a welcome-back link goes to the passkey step, and a passkey sign-in into the app. When the network ends it,
 * the screen goes where the reason belongs: the join form (the name or the invite), the sign-in screen
 * (this browser can't get in), or Not Approved.
 */
async function runEntry(): Promise<void> {
  stopLink();
  let lib: Joining | undefined;
  let kind: "opening" | "entering" | "returning" | "session" = state.finishing?.kind ?? "opening";
  set({ phase: "finishing", finishing: { kind, working: true, line: "" } });
  try {
    lib = await joining();
    await lib.oneTab(async () => {
      const entry = await lib!.keptEntry(store, location.host);
      if (!entry) {
        // Another tab finished it, or started over: what it kept decides.
        identity = await store.get<Identity>("identity").catch(() => undefined);
        if (identity && (await store.get("session").catch(() => undefined))) return void location.reload();
        return set({ phase: "out", finishing: null });
      }
      kind = entry.kind;
      set({ finishing: { kind, working: true, line: "" } });
      try {
        const { identity: joined, standing } = await lib!.finish(door(), entry);
        identity = joined;
        if (standing === "pending") return set({ phase: "pending", finishing: null });
        set({ finishing: null, fid: joined.fid, seenAt: seconds(), updatesSeenAt: seconds() });
        // A new account, or one back with a link, saves a passkey next: often its only other way in.
        if (entry.kind !== "entering") {
          set({ phase: "passkey" });
          void readyNewPasskey();
        } else {
          void enterApp();
        }
      } catch (error) {
        if (!(error instanceof lib!.EntryRefused)) throw error;
        if (error.to === "refused") {
          await forget();
          return set({ phase: "refused", finishing: null });
        }
        if (error.to === "join" && route(state.path).invite) return set({ phase: "out", finishing: null, joinProblem: { username: entry.username ?? "", message: error.message } });
        // The sign-in screen, saying why.
        await forget();
        history.replaceState(null, "", "/");
        set({ phase: "out", path: "/", finishing: null, signInProblem: error.message });
      }
    });
  } catch (error) {
    set({ finishing: { kind, working: false, line: lib ? lib.entryWords(error) : plainWords(error) } });
  }
}

/** Into the app, at Home, reading the network. */
async function enterApp() {
  set({ phase: "in", finishing: null });
  navigate("/");
  await refresh();
}

/** Try Again on the Finishing screen, and Continue on "Finish …?": the kept entry from where it stopped, or a session for the kept keys. */
export async function finishAgain() {
  if (await keptEntry()) return void (await runEntry());
  if (!identity) return set({ phase: "out", finishing: null, asking: null });
  set({ phase: "finishing", asking: null, finishing: { kind: "session", working: true, line: "" } });
  await resume();
}

/**
 * Start Over, from Finishing or "Finish …?": the kept entry goes, with its keys, and the first screen
 * comes back. The screen asks first when an account may already be open, or a link spent (entry.ts, `startOverWarning`).
 */
export async function startOverEntry() {
  // Only a kept entry starts over. A browser that's already a device of its account, with no entry, keeps
  // its keys: they may be its only way in, and Sign Out is where it's asked about that.
  if (!(await keptEntry()) && identity?.device) return;
  const lib = await joining().catch(() => null);
  await lib?.oneTab(async () => void (await lib.dropEntry(store)));
  // Whatever keys the entry got as far as keeping go with it.
  await forget();
  set({ phase: "out", finishing: null, asking: null });
}

/** What Start Over asks first, or null: an account may already be open for the kept entry, or its link spent. */
export async function startOverWarns(): Promise<string | null> {
  const entry = await keptEntry();
  if (!entry) return null;
  return (await joining()).startOverWarning(entry);
}

/**
 * Join with a Passkey (WebJoin): a device key is made and kept with the invite and the name before
 * anything is sent, then the account is opened, joined and signed in on the Finishing screen, and the
 * passkey is a step of its own. Refuses to start while another join or sign-in is kept on this
 * computer, so two tabs never share one. Answers what's in the way, or null.
 */
export async function joinWithPasskey(typed: string): Promise<string | null> {
  const invite = state.invite;
  if (!invite?.accounts) return "This invite can't open an account.";
  set({ joinProblem: null });
  try {
    const lib = await joining();
    const begun = await lib.oneTab(async () => {
      if (await lib.keptEntry(store, location.host)) return false;
      await lib.beginOpening(door(), invite.code, typed);
      return true;
    });
    if (!begun) return "Another tab is already joining or signing in. Finish there, or reload this page.";
    set({ finishing: { kind: "opening", working: true, line: "" } });
    await runEntry();
    return null;
  } catch (error) {
    return plainWords(error);
  }
}

/** A passkey sign-in's device key and challenge, asked as the sign-in screen opens, so a click goes straight to the prompt. */
let signInStart: Promise<SignInStart | undefined> | undefined;

/**
 * The device key a passkey sign-in uses is kept before `POST /passkeys/signin` goes out, so a lost
 * answer asks again with the same key, which the network takes again for the same member, and no
 * second device is let in.
 */
const SIGNIN_DEVICE = "signinDevice";

export function readyPasskeySignIn() {
  if (!state.accounts || state.phase !== "out") return;
  signInStart = (async () => {
    const lib = await joining();
    const kept = await store.get<Key>(SIGNIN_DEVICE).catch(() => undefined);
    const start = await lib.startPasskeySignIn(api, kept);
    if (!kept) await store.set(SIGNIN_DEVICE, start.device).catch(() => undefined);
    return start;
  })().catch(() => undefined);
}

/**
 * Signs in with a passkey (WebSignIn): the browser's prompt, then the network lets the kept device key
 * in as the passkey's member. That device is kept as an entry at once, so a join or session that fails
 * is tried again with it, not with another prompt and another device. Answers what went wrong before
 * then (the network's words when it refuses, such as a Farcaster account's passkey), or null.
 */
export async function signInWithPasskey(): Promise<string | null> {
  let lib: Joining | undefined;
  try {
    lib = await joining();
    let start = await signInStart;
    signInStart = undefined;
    if (!lib.fresh(start)) {
      const kept = await store.get<Key>(SIGNIN_DEVICE).catch(() => undefined);
      start = await lib.startPasskeySignIn(api, kept);
      await store.set(SIGNIN_DEVICE, start.device).catch(() => undefined);
    }
    const let_in = await lib.passkeySignIn(api, lib.browserCredentials(), location.host, start);
    const begun = await lib.oneTab(async () => {
      if (await lib!.keptEntry(store, location.host)) return false;
      await lib!.beginEntering(door(), let_in.account, let_in.device);
      await store.delete(SIGNIN_DEVICE).catch(() => undefined);
      return true;
    });
    if (!begun) return "Another tab is already joining or signing in. Finish there, or reload this page.";
  } catch (error) {
    // The kept key is another member's, or was signed out: the next try makes a new one.
    if (error instanceof ApiError && error.code === "device-known") await store.delete(SIGNIN_DEVICE).catch(() => undefined);
    readyPasskeySignIn();
    return lib ? lib.passkeyWords(error, "use") : plainWords(error);
  }
  set({ finishing: { kind: "entering", working: true, line: "" } });
  await runEntry();
  return null;
}

/**
 * Whether this browser may make or remove passkeys: only one with a device key of its own. One a phone
 * signed in by scanning holds only a network key, and the network refuses it (403).
 */
export const changesPasskeys = () => !!identity?.device;

/**
 * Whether passkeys mean anything to this browser: the network keeps accounts, and this is a browser
 * with a key of its own, or a phone signed it in for an account the network keeps. A Farcaster
 * member's passkey lets no device in yet (`passkey-not-yet`), so a browser their phone signed in
 * offers none of it.
 */
export const passkeysHere = () => state.accounts && (changesPasskeys() || state.fid >= FIRST_MEMBER_NUMBER);

/** The options for a new passkey, asked ahead as the passkey step or the Passkeys pane opens. A challenge lasts 5 minutes. */
let newPasskey: { options: Promise<PasskeyMakeOptions | undefined>; asked: number } | undefined;

async function readyNewPasskey() {
  await accountsRead;
  if ((state.accounts || state.phase === "passkey") && changesPasskeys()) newPasskey = { options: joining().then((lib) => lib.passkeyOptions(api)).catch(() => undefined), asked: Date.now() };
}

/** Reads the member's passkeys. Until a read succeeds the list is marked stale, so nothing trusts an old one. */
async function readPasskeys() {
  await accountsRead;
  if (!passkeysHere()) return;
  set({ passkeysStale: true });
  await guarded(async () => set({ passkeys: (await api.request<{ passkeys: Passkey[] }>("GET", "/passkeys")).data.passkeys, passkeysStale: false }));
}

/** Makes a passkey on this browser, with options asked ahead when there are fresh ones. Answers what went wrong, or null. */
export async function addPasskey(): Promise<string | null> {
  const ahead = newPasskey && Date.now() - newPasskey.asked < 4 * 60_000 ? await newPasskey.options : undefined;
  newPasskey = undefined;
  let lib: Joining | undefined;
  try {
    lib = await joining();
    await lib.makePasskey(api, lib.browserCredentials(), browserName(navigator.userAgent), ahead);
    set({ notice: "Passkey saved" });
    return null;
  } catch (error) {
    return lib ? lib.passkeyWords(error, "make") : plainWords(error);
  } finally {
    void readyNewPasskey();
    if (state.phase === "in") await readPasskeys();
  }
}

/** The passkey step after joining: Save a Passkey, then into the app. Answers what went wrong, and stays. */
export async function savePasskeyStep(): Promise<string | null> {
  const trouble = await addPasskey();
  if (!trouble) void enterApp();
  return trouble;
}

/** Not Now on the passkey step: into the app. Settings › Passkeys offers it again. */
export const skipPasskeyStep = () => void enterApp();

/** Removes one of the member's passkeys. Devices it let in stay signed in. Answers what went wrong, or null. */
export async function removePasskey(id: string): Promise<string | null> {
  try {
    await api.request("DELETE", `/passkeys/${id}`);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) return (await joining().catch(() => null))?.passkeyWords(error, "make") ?? plainWords(error);
  }
  set({ passkeys: (state.passkeys ?? []).filter((each) => each.id !== id) });
  void readyNewPasskey();
  return null;
}

/** Ready for the last-way-in question: this browser's passkey options asked ahead, so Save a Passkey there goes straight to the prompt. */
export const readyLastWayIn = () => void readyNewPasskey();

/** Where a sign-in by scanning lands: in the network, waiting for its admin, or turned away. */
async function entered(standing: "approved" | "pending" | "refused") {
  if (standing === "approved" && identity) {
    set({ phase: "in", fid: identity.fid, seenAt: seconds(), updatesSeenAt: seconds() });
    navigate("/");
    return void (await refresh());
  }
  if (standing === "refused") await forget();
  set({ phase: standing === "approved" ? "out" : standing });
}

/** A code lasts two minutes, then a new one replaces it, so an old picture of the screen opens nothing. */
const LINK_SECONDS = 120;
const ASK_EVERY_MS = 2000;
let linkKey: Key | undefined;
let linkTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Shows a fresh code on the sign-in screen: a new key and its link. Then
 * asks the network every two seconds, while the tab shows, whether an iPhone has approved the key.
 */
export async function startLink() {
  clearTimeout(linkTimer);
  if (state.phase !== "out") return;
  const key = await newKey();
  linkKey = key;
  const made = seconds();
  const url = linkURL(location.origin, key.publicKey, browserName(navigator.userAgent), made, route(state.path).invite ?? undefined);
  set({ link: { url, made } });
  linkTimer = setTimeout(() => void askAgain(), ASK_EVERY_MS);
}

/** Stops asking, and forgets the key no phone approved. */
export function stopLink() {
  clearTimeout(linkTimer);
  linkKey = undefined;
  if (state.link) set({ link: null });
}

async function askAgain() {
  const key = linkKey;
  if (!key || state.phase !== "out" || !state.link) return;
  if (seconds() - state.link.made > LINK_SECONDS) return void startLink();
  if (document.visibilityState === "visible") {
    try {
      const answer = await askLink(api, location.host, key);
      if (linkKey !== key) return;
      // The phone's device key vouches for this one, so the browser keeps only its own key and whose it is.
      identity = { fid: answer.fid, host: location.host, network: key };
      await store.set("identity", identity);
      stopLink();
      return void (await entered(answer.status === "approved" ? await openSession(api, store, identity) : "pending"));
    } catch (error) {
      if (error instanceof Offline) {
        if (!state.offline) set({ offline: true });
      } else if (error instanceof ApiError && error.status === 404) {
        if (state.offline) set({ offline: false });
      } else if (error instanceof ApiError && error.status === 403) {
        // The key was ended before it ever signed in: a new code.
        return void startLink();
      } else {
        console.error(error);
      }
    }
  }
  linkTimer = setTimeout(() => void askAgain(), ASK_EVERY_MS);
}

/** Ends one of the member's keys. Ending this browser's own signs it out for good and forgets what it kept. */
export async function endKey(key: string) {
  const own = key === ownKey();
  try {
    await api.request("DELETE", `/me/keys/${key}`);
  } catch (error) {
    // Signing this browser out doesn't wait for a connection: its key can't leave this computer, so
    // forgetting it here ends it, and the network's copy only waits to expire.
    if (error instanceof Offline) {
      if (!own) return set({ offline: true });
    } else if (!(error instanceof ApiError) || (error.status !== 404 && error.status !== 401)) return console.error(error);
  }
  if (!own) {
    set({ keys: (state.keys ?? []).filter((entry) => entry.key !== key) });
    // Its line in Activity now says it was signed out.
    return guarded(async () => set({ activity: await reading<ActivityPage>(ACTIVITY) }));
  }
  await forget();
  history.replaceState(null, "", "/");
  set({ phase: "out", path: "/", network: null, members: [], feed: null, activity: null, thread: null, keys: null, passkeys: null });
}

/**
 * Leaves the network: the member's posts, replies and likes there are deleted, and every key of theirs
 * ends, this browser's too. So what this browser kept goes, as when it signs out. Needs a connection.
 */
export async function leave() {
  const left = state.network?.name ?? "";
  try {
    await api.request("POST", "/leave");
  } catch (error) {
    return set({ notice: error instanceof Offline ? "Leaving needs a connection. Try again when you're back online." : error instanceof Error ? error.message : "That didn't go through." });
  }
  await forget();
  history.replaceState(null, "", "/");
  set({ phase: "left", left, path: "/", network: null, members: [], feed: null, activity: null, thread: null, keys: null, passkeys: null });
}

/** Back to the sign-in step, from a screen that ends one: not approved, signed out, or left. */
export function startOver() {
  set({ phase: "out", link: null });
}

export function view(pictures: { src: string; width: number; height: number }[], index: number, caption: { name: string; text: string }) {
  set({ viewer: { pictures, index, caption } });
}
