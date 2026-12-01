import type {
  Account, ActivityPage, AppError, FeedPage, JoinRequest, JoinStatus, KeyApproval, Member, MyKey, NetworkInfo, Passkey, PasskeyMakeOptions, PasskeyUseOptions, ProfileChange, PushSettings,
  Lobby, LobbyLine, PushTarget, SentPreview, Session, SessionRequest, Stories,
  PostLikers, StoryViews, TestPushResult, Thread, ThreadsPage, UpdatesPage, UploadedImage,
} from "../src/protocol/api.ts";
import { deviceText, networkOrigin } from "../src/protocol/approvals.ts";
import { makeLike, makePost, makeRemoval, makeStory, makeUnlike } from "../src/protocol/messages.ts";
import type { Draft, PostRef, SignedMessage, StoryDraft } from "../src/protocol/messages.ts";
import { toHex } from "../src/protocol/protobuf.ts";
import { usernameKey } from "../src/protocol/usernames.ts";
import { accountRequest, approveNetworkKey, Ed25519Key, signSession } from "./keys.ts";
import type { Identity, NetworkApproval } from "./keys.ts";
import { SoftPasskey } from "./passkey.ts";
import type { Bend } from "./passkey.ts";

const unbase64url = (text: string) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (character) => character.charCodeAt(0));

export class NetworkError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown) {
    const message = typeof body === "object" && body && "message" in body ? String(body.message) : `The server answered ${status}`;
    super(message);
    this.status = status;
    this.body = body;
  }
}

export interface NetworkMembership {
  host: string;
  networkKey: Ed25519Key;
  approval: NetworkApproval;
  token?: string;
  expires?: number;
}

type Fetch = typeof fetch;

/** Talks to one network as one person, the way the apps will. For scripts and tests. */
export class NetworkClient {
  readonly identity: Identity;
  readonly membership: NetworkMembership;
  /**
   * What this client says it can show, sent as `Fatline-Features` on every request when set, such as
   * "feedback-replies" for the admin's replies to feedback (docs/NETWORK.md, Feedback). Empty, it reads
   * as older apps do.
   */
  features = "";
  private readonly send: Fetch;
  private readonly now: () => Date;

  constructor(identity: Identity, membership: NetworkMembership, options: { fetch?: Fetch; now?: () => Date } = {}) {
    this.identity = identity;
    this.membership = membership;
    this.send = options.fetch ?? fetch;
    this.now = options.now ?? (() => new Date());
  }

  /** A new network key for `host`, approved by this device. */
  static forNetwork(identity: Identity, host: string, options: { fetch?: Fetch; now?: () => Date } = {}) {
    const networkKey = Ed25519Key.random();
    const approval = approveNetworkKey(identity, host, networkKey, (options.now ?? (() => new Date()))());
    return new NetworkClient(identity, { host, networkKey, approval }, options);
  }

  /**
   * Opens an account with an invite and a username, then joins it with a new network key. The device
   * key is a new one unless `device` gives it: the invite is what the network trusts it on. Not signed
   * in yet: call `signIn`.
   */
  static async openAccount(host: string, account: { invite: string; username: string; device?: Ed25519Key }, options: { fetch?: Fetch; now?: () => Date } = {}) {
    const now = options.now ?? (() => new Date());
    const { device, request } = accountRequest(host, usernameKey(account.username), account.invite, now(), account.device);
    const response = await (options.fetch ?? fetch)(`${networkOrigin(host)}/api/v1/accounts`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...request, username: account.username }), redirect: "error",
    });
    const answer = await readJSON(response);
    if (!response.ok) throw new NetworkError(response.status, answer);
    const identity: Identity = { fid: (answer as Account).fid, custody: "", device, approval: { issuedAt: 0, signature: "" } };
    const client = NetworkClient.forNetwork(identity, host, options);
    const status = await client.join();
    if (status !== "approved") throw new Error(`The new account's device wasn't let in: ${status}`);
    return client;
  }

  /**
   * Lets a new device in with a passkey made on another one, then joins with a new network key, as
   * `openAccount` does after an invite. Not signed in yet: call `signIn`.
   */
  static async signInWithPasskey(host: string, passkey: SoftPasskey, options: { fetch?: Fetch; now?: () => Date } = {}) {
    const send = async (path: string, body?: unknown) => {
      const response = await (options.fetch ?? fetch)(`${networkOrigin(host)}/api/v1${path}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), redirect: "error",
      });
      const answer = await readJSON(response);
      if (!response.ok) throw new NetworkError(response.status, answer);
      return answer;
    };
    // A key for this network alone, which the passkey's challenge is made for and which signs for it too.
    const device = Ed25519Key.random();
    const deviceKey = toHex(device.publicKey);
    const asked = (await send("/passkeys/signin/options", { deviceKey })) as PasskeyUseOptions;
    const account = (await send("/passkeys/signin", {
      ...passkey.use({ origin: networkOrigin(host), challenge: unbase64url(asked.challenge) }),
      deviceKey, deviceSignature: device.signText(deviceText(host, device.publicKey, asked.challenge)),
    })) as Account;
    const identity: Identity = { fid: account.fid, custody: "", device, approval: { issuedAt: 0, signature: "" } };
    const client = NetworkClient.forNetwork(identity, host, options);
    const status = await client.join();
    if (status !== "approved") throw new Error(`The device the passkey let in couldn't join: ${status}`);
    return client;
  }

  /**
   * Opens a welcome-back link the admin made, on a new device, then joins with a new network key. Not
   * signed in yet: call `signIn`.
   */
  static async openWelcomeBack(host: string, code: string, options: { fetch?: Fetch; now?: () => Date } = {}) {
    const device = Ed25519Key.random();
    const response = await (options.fetch ?? fetch)(`${networkOrigin(host)}/api/v1/welcome-back`, {
      method: "POST", headers: { "content-type": "application/json" }, redirect: "error",
      body: JSON.stringify({ code, deviceKey: toHex(device.publicKey), deviceSignature: device.signText(deviceText(host, device.publicKey, code)) }),
    });
    const answer = await readJSON(response);
    if (!response.ok) throw new NetworkError(response.status, answer);
    const identity: Identity = { fid: (answer as Account).fid, custody: "", device, approval: { issuedAt: 0, signature: "" } };
    const client = NetworkClient.forNetwork(identity, host, options);
    const status = await client.join();
    if (status !== "approved") throw new Error(`The device the link let in couldn't join: ${status}`);
    return client;
  }

  /** The admin's: a welcome-back link for a member, signing their devices out first with `signOut`. */
  welcomeBack(fid: number, options: { signOut?: boolean } = {}) {
    return this.request<{ link: string; code: string; expires: number }>("POST", `/admin/members/${fid}/welcome-back`, { json: options });
  }

  /** Makes a passkey for this member, kept in memory, as a phone or a browser would keep one. */
  async makePasskey(label?: string): Promise<SoftPasskey> {
    const asked = await this.request<PasskeyMakeOptions>("POST", "/passkeys/options");
    const { passkey, response } = SoftPasskey.make({
      rpId: asked.rp.id, origin: networkOrigin(this.host), challenge: unbase64url(asked.challenge), userId: unbase64url(asked.user.id),
    });
    await this.request("POST", "/passkeys", { json: { ...response, ...(label ? { label } : {}) } });
    return passkey;
  }

  /** Checks one of the member's passkeys here, as the phone's sheet would answer: `{ id, used }`. */
  async checkPasskey(passkey: SoftPasskey, bend: Bend = {}): Promise<{ id: string; used: number }> {
    const asked = await this.request<{ challenge: string }>("POST", "/passkeys/check/options");
    return this.request("POST", "/passkeys/check", { json: passkey.use({ origin: networkOrigin(this.host), challenge: unbase64url(asked.challenge) }, bend) });
  }

  async passkeys(): Promise<Passkey[]> {
    return (await this.request<{ passkeys: Passkey[] }>("GET", "/passkeys")).passkeys;
  }

  async removePasskey(id: string) {
    await this.request("DELETE", `/passkeys/${id}`);
  }

  get host() {
    return this.membership.host;
  }

  get fid() {
    return this.identity.fid;
  }

  joinRequest(options: { invite?: string; avatar?: string; push?: PushTarget } = {}): JoinRequest {
    return {
      fid: this.fid,
      deviceKey: toHex(this.identity.device.publicKey),
      // Only a device a custody address approved before its network left Farcaster has an approval to
      // send, as builds 40 and 41 still do; the network ignores it.
      ...(this.identity.custody ? { deviceApproval: this.identity.approval } : {}),
      networkKey: toHex(this.membership.networkKey.publicKey),
      networkApproval: this.membership.approval,
      ...(options.invite ? { invite: options.invite } : {}),
      ...(options.avatar ? { avatar: options.avatar } : {}),
      ...(options.push ? { push: options.push } : {}),
    };
  }

  /** With `push`, this device also hears from the network. */
  async join(options: { invite?: string; avatar?: string; push?: PushTarget } = {}): Promise<JoinStatus> {
    const answer = await this.request<{ status: JoinStatus }>("POST", "/join", { json: this.joinRequest(options), signedIn: false });
    return answer.status;
  }

  /**
   * Approves a key a browser holds, as the iPhone does after scanning its code: this device signs for
   * the browser's key and sends the join for it, with what the browser calls itself. The browser then
   * asks POST /link who approved it, and signs in.
   */
  async approveBrowser(publicKey: Uint8Array, label?: string, options: { invite?: string } = {}): Promise<JoinStatus> {
    const request: JoinRequest = {
      ...this.joinRequest(options),
      networkKey: toHex(publicKey),
      networkApproval: approveNetworkKey(this.identity, this.host, { publicKey }, this.now()),
      ...(label ? { label } : {}),
    };
    const answer = await this.request<{ status: JoinStatus }>("POST", "/join", { json: request, signedIn: false });
    return answer.status;
  }

  /** This person's own live keys here: each device's, and each browser a device approved. */
  async keys(): Promise<MyKey[]> {
    return (await this.request<{ keys: MyKey[] }>("GET", "/me/keys")).keys;
  }

  /** Ends one of this person's own keys, which signs that device or browser out for good. */
  async endKey(key: string) {
    await this.request("DELETE", `/me/keys/${key}`);
  }

  /** Gets a session token once the admin has let this person in. */
  async signIn(): Promise<JoinStatus> {
    const signed = signSession(this.fid, this.host, this.membership.networkKey, this.now());
    const body: SessionRequest = { fid: this.fid, networkKey: toHex(this.membership.networkKey.publicKey), ...signed };
    const response = await this.fetch("POST", "/session", { json: body, signedIn: false });
    const answer = await readJSON(response);
    if (response.status === 200) {
      const session = answer as Session;
      this.membership.token = session.token;
      this.membership.expires = session.expires;
      return "approved";
    }
    if (response.status === 202) return "pending";
    if (response.status === 403) return "refused";
    throw new NetworkError(response.status, answer);
  }

  async submit(message: SignedMessage): Promise<string> {
    const answer = await this.request<{ hash: string }>("POST", "/messages", { bytes: message.bytes, type: "application/octet-stream" });
    return answer.hash;
  }

  async post(draft: Draft) {
    return this.submit(await makePost(this.fid, draft, this.membership.networkKey, this.now()));
  }

  /** A story, on a network that takes them: a line, one of this network's images, or both. */
  async story(draft: StoryDraft) {
    return this.submit(await makeStory(this.fid, draft, this.membership.networkKey, this.now()));
  }

  /** Live stories, grouped by person, this person's first. */
  stories() {
    return this.request<Stories>("GET", "/stories");
  }

  /** The Lobby's lines after line `after`, and who's here; `here` counts this person among them. Six hours' with `lobby-6h` in `features`, else the last hour's. */
  lobby(after = 0, here = false) {
    return this.request<Lobby>("GET", `/lobby?after=${after}${here ? "&here=1" : ""}`);
  }

  /** A line in the Lobby, gone in six hours (its `ends` says an hour without `lobby-6h` in `features`). */
  say(text: string) {
    return this.request<LobbyLine>("POST", "/lobby", { json: { text } });
  }

  /**
   * GET /lobby/live: the Lobby's live room, a WebSocket that says "new" whenever the room changes, so
   * the app reads `lobby` then. Node's WebSocket sends the token as a header, as the iPhone app does.
   */
  live(): WebSocket {
    if (!this.membership.token) throw new Error("Not signed in to this network");
    const address = `${networkOrigin(this.host).replace(/^http/, "ws")}/api/v1/lobby/live`;
    const init = { headers: { authorization: `Bearer ${this.membership.token}` } };
    return new WebSocket(address, init as unknown as string[]);
  }

  /** Marks a story watched. */
  async seen(hash: string) {
    await this.request("POST", `/stories/${hash}/seen`);
  }

  /** Who liked a post, newest first, a page at a time. */
  likers(hash: string, cursor?: string, limit?: number) {
    const query = new URLSearchParams();
    if (cursor) query.set("cursor", cursor);
    if (limit !== undefined) query.set("limit", String(limit));
    return this.request<PostLikers>("GET", `/posts/${hash}/likes${query.size ? `?${query}` : ""}`);
  }

  /** Who watched one of this person's stories. */
  views(hash: string) {
    return this.request<StoryViews>("GET", `/stories/${hash}/views`);
  }

  /** Previews of a post's own links, read by this app, with any picture uploaded first. */
  async sendPreviews(hash: string, previews: SentPreview[]) {
    await this.request("PUT", `/posts/${hash}/previews`, { json: { previews } });
  }

  async reply(parent: PostRef, draft: Omit<Draft, "parent">) {
    return this.post({ ...draft, parent });
  }

  async like(target: PostRef) {
    return this.submit(await makeLike(this.fid, target, this.membership.networkKey, this.now()));
  }

  async unlike(target: PostRef) {
    return this.submit(await makeUnlike(this.fid, target, this.membership.networkKey, this.now()));
  }

  async remove(hash: string) {
    return this.submit(await makeRemoval(this.fid, hash, this.membership.networkKey, this.now()));
  }

  uploadImage(bytes: Uint8Array, type: "image/jpeg" | "image/png" | "image/gif") {
    return this.request<UploadedImage>("POST", "/media", { bytes, type });
  }

  network() {
    return this.request<NetworkInfo>("GET", "/network");
  }

  /** The feed's posts, or with `replies` its posts and replies. */
  feed(cursor?: string, options: { replies?: boolean } = {}) {
    return this.request<FeedPage>("GET", "/feed" + query({ cursor, replies: options.replies ? "1" : undefined }));
  }

  /** The feed one conversation an item: each post with its newest reply, and whether more are behind it. */
  threads(cursor?: string) {
    return this.request<ThreadsPage>("GET", "/feed" + query({ cursor, threads: "1" }));
  }

  thread(hash: string) {
    return this.request<Thread>("GET", `/posts/${hash}`);
  }

  /**
   * Replies and mentions, or with `likes` likes on this person's posts too, with `stories` likes on their
   * stories, with `browsers` the browsers signed in to their account lately, and with `joins` who joined.
   */
  activity(cursor?: string, options: { likes?: boolean; quotes?: boolean; stories?: boolean; storyReplies?: boolean; inbox?: boolean; browsers?: boolean; joins?: boolean } = {}) {
    return this.request<ActivityPage>("GET", "/activity" + query({
      cursor, likes: options.likes ? "1" : undefined, quotes: options.quotes ? "1" : undefined, stories: options.stories ? "1" : undefined,
      storyreplies: options.storyReplies ? "1" : undefined,
      inbox: options.inbox ? "1" : undefined, browsers: options.browsers ? "1" : undefined, joins: options.joins ? "1" : undefined,
    }));
  }

  /** An error the app showed, for the admin. */
  async reportError(error: AppError, headers: Record<string, string> = {}) {
    await this.request("POST", "/errors", { json: error, headers });
  }

  async members() {
    return (await this.request<{ members: Member[] }>("GET", "/members")).members;
  }

  /** How a network key that signed a post here was approved, for checking the post without trusting the server. */
  keyApproval(key: string) {
    return this.request<KeyApproval>("GET", `/keys/${key}`);
  }

  updateProfile(change: ProfileChange) {
    return this.request<Member>("PATCH", "/me", { json: change });
  }

  /** Where and what this device hears from the network. */
  async setPush(settings: PushSettings) {
    await this.request("PUT", "/me/push", { json: settings });
  }

  async removePush() {
    await this.request("DELETE", "/me/push");
  }

  /** A test notification to this device, sent at once, and what the relay said of it. */
  async testPush() {
    return this.request<TestPushResult>("POST", "/me/push/test");
  }

  /** The newest post this member has had on screen, by its time, so twice-a-day summaries leave it out. */
  async setSeen(time: number) {
    await this.request("PUT", "/me/seen", { json: { time } });
  }

  async mute(fid: number) {
    await this.request("PUT", `/mutes/${fid}`);
  }

  async unmute(fid: number) {
    await this.request("DELETE", `/mutes/${fid}`);
  }

  async report(post: string, note?: string) {
    await this.request("POST", "/reports", { json: note ? { post, note } : { post } });
  }

  async leave() {
    await this.request("POST", "/leave");
  }

  /** What's new in the Fatline apps, as fatline.tech lists it, passed on by the network. */
  async updates() {
    return (await this.request<UpdatesPage>("GET", "/updates")).updates;
  }

  // The admin's JSON routes.

  /** The admin's: signs a member out on every device. */
  async signOutMember(fid: number) {
    await this.request("POST", `/admin/members/${fid}/sign-out`);
  }

  async removeMember(fid: number) {
    await this.request("POST", `/admin/members/${fid}/remove`);
  }

  async blocks() {
    return (await this.request<{ blocks: { fid: number; username: string | null; blocked: number }[] }>("GET", "/admin/blocks")).blocks;
  }

  async unblock(fid: number) {
    await this.request("DELETE", `/admin/blocks/${fid}`);
  }

  async invites() {
    return (await this.request<{ invites: Invite[] }>("GET", "/admin/invites")).invites;
  }

  createInvite(options: { code?: string; uses?: number | null; expires?: number | null; note?: string } = {}) {
    return this.request<Invite>("POST", "/admin/invites", { json: options });
  }

  async revokeInvite(code: string) {
    await this.request("DELETE", `/admin/invites/${encodeURIComponent(code)}`);
  }

  settings() {
    return this.request<AdminSettings>("GET", "/admin/settings");
  }

  updateSettings(change: Partial<AdminSettings>) {
    return this.request<AdminSettings>("PATCH", "/admin/settings", { json: change });
  }

  async reports() {
    return (await this.request<{ reports: { id: number; post: string; postFid: number; fid: number; note: string; here: boolean }[] }>("GET", "/admin/reports")).reports;
  }

  async resolveReport(id: number) {
    await this.request("POST", `/admin/reports/${id}/resolve`);
  }

  async log() {
    return (await this.request<{ entries: { id: number; time: number; admin: number | null; action: string; detail: unknown }[] }>("GET", "/admin/log")).entries;
  }

  async adminLink() {
    return (await this.request<{ url: string }>("POST", "/admin-link")).url;
  }

  /**
   * The admin pages, signed in by an admin link as a browser would be: `page` reads one, and `submit`
   * sends one of its forms, answering where it went (with `?message=` or `?error=`).
   */
  async adminPages() {
    const link = new URL(await this.adminLink());
    const signedIn = await this.send(link.href, { redirect: "manual" });
    await signedIn.arrayBuffer();
    const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0]!;
    if (!cookie) throw new Error(`The admin link answered ${signedIn.status} with no sign-in`);
    let csrf = "";
    const page = async (path: string) => {
      const response = await this.send(`${link.origin}${path}`, { headers: { cookie }, redirect: "manual" });
      const html = await response.text();
      csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? csrf;
      return { status: response.status, html };
    };
    const submit = async (path: string, fields: Record<string, string> = {}) => {
      if (!csrf) await page("/admin/requests");
      const response = await this.send(`${link.origin}${path}`, {
        method: "POST", redirect: "manual",
        headers: { cookie, origin: link.origin, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ csrf, ...fields }).toString(),
      });
      await response.arrayBuffer();
      return response.headers.get("location") ?? `${response.status}`;
    };
    return { page, submit };
  }

  private async request<Answer>(method: string, path: string, body: RequestBody = {}): Promise<Answer> {
    const response = await this.fetch(method, path, body);
    const answer = await readJSON(response);
    if (!response.ok) throw new NetworkError(response.status, answer);
    return answer as Answer;
  }

  private fetch(method: string, path: string, body: RequestBody) {
    const headers: Record<string, string> = { ...(this.features ? { "fatline-features": this.features } : {}), ...body.headers };
    if (body.signedIn !== false) {
      if (!this.membership.token) throw new Error("Not signed in to this network");
      headers.authorization = `Bearer ${this.membership.token}`;
    }
    let payload: RequestInit["body"];
    if (body.json !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body.json);
    } else if (body.bytes) {
      headers["content-type"] = body.type ?? "application/octet-stream";
      payload = body.bytes as RequestInit["body"];
    }
    return this.send(`${networkOrigin(this.host)}/api/v1${path}`, { method, headers, body: payload, redirect: "error" });
  }
}

export interface Invite {
  code: string;
  usesLeft: number | null;
  expires: number | null;
  created: number;
  used: number;
  revoked: number | null;
  note: string | null;
  forFid: number | null;
  forUsername: string | null;
  usedBy: number | null;
  usedByUsername: string | null;
  /** `https://<host>/i/<code>`, which opens the app or the invite page. */
  link: string;
}

/** `GET /admin/settings`, and what `PATCH /admin/settings` takes, each optional. */
export interface AdminSettings {
  name: string;
  retention: "14 days" | "30 days" | "forever";
  admitFollows: boolean;
  feedback: boolean;
  screenshots: "allowed" | "names" | "posts";
  /** To change: on or off. As answered: when it was turned on, in seconds, or null. */
  passkeyNudge?: boolean | number | null;
}

interface RequestBody {
  json?: unknown;
  bytes?: Uint8Array;
  type?: string;
  signedIn?: boolean;
  headers?: Record<string, string>;
}

async function readJSON(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined;
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 200) };
  }
}

function query(parameters: Record<string, string | undefined>) {
  const entries = Object.entries(parameters).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return entries.length ? "?" + new URLSearchParams(entries).toString() : "";
}
