/** The JSON a network server answers with. See docs/NETWORK.md. */

export type JoinStatus = "approved" | "pending" | "refused";

/** POST /accounts: opens an account on a network that keeps its own. The signature is the device key's, over `accountText`. */
export interface AccountRequest {
  invite: string;
  username: string;
  deviceKey: string;
  issued: number;
  signature: string;
}

export interface Account {
  fid: number;
  username: string;
  role: "admin" | "member";
}

/** POST /passkeys/options, as WebAuthn's `create` takes it, with bytes as base64url. */
export interface PasskeyMakeOptions {
  challenge: string;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: "public-key"; alg: number }[];
  excludeCredentials: { type: "public-key"; id: string }[];
  authenticatorSelection: { residentKey: "required"; userVerification: "required" };
  attestation: "none";
  timeout: number;
}

/** POST /passkeys/signin/options, as WebAuthn's `get` takes it. */
export interface PasskeyUseOptions {
  challenge: string;
  rpId: string;
  userVerification: "required";
  timeout: number;
}

/** One of a member's own passkeys, in GET /passkeys. */
export interface Passkey {
  id: string;
  label: string | null;
  added: number;
  used: number | null;
  synced: boolean;
}

export interface JoinRequest {
  fid: number;
  deviceKey: string;
  /** The custody address's approval of the device key. Left out by a network account's device, which has none. */
  deviceApproval?: { issuedAt: number; signature: string };
  networkKey: string;
  networkApproval: { issued: number; signature: string };
  invite?: string;
  avatar?: string;
  push?: PushTarget;
  /** A name for the network key, such as "Chrome on Mac", when a device approves a browser's key. At most 64 characters. */
  label?: string;
  /**
   * What a device the network took itself calls its own key, such as "Chrome on Mac", for its member's
   * list of keys. At most 64 characters. It names the key and limits nothing, unlike `label`.
   */
  name?: string;
}

/** POST /link: a network key asking whether it's been approved, signed as `linkText`. */
export interface LinkRequest {
  networkKey: string;
  issued: number;
  /** 16 random bytes, as hex. */
  nonce: string;
  signature: string;
}

/** Whose key it is, and where they stand: "approved" can sign in, "pending" is waiting for the admin. */
export interface LinkAnswer {
  fid: number;
  status: "approved" | "pending";
}

/** One of the signed-in member's own network keys: a device's, or a browser's a device approved. */
export interface MyKey {
  key: string;
  /** The name it was approved with, or null for an app's own key. */
  label: string | null;
  /** What a device with a key of its own called this one, such as a browser that signed in with a passkey. Left out when it gave none. */
  name?: string;
  /** When the network first saw it, in Unix seconds. */
  added: number;
  /** The key this request's session belongs to. */
  current: boolean;
  /** It has a session that hasn't ended. */
  signedIn: boolean;
}

/**
 * Where a device hears from a network: a relay this network lists, its handle there, the 32-byte key
 * notes are sealed with, as hex, and the time zone its twice-a-day summaries follow.
 */
export interface PushTarget {
  relay: string;
  handle: string;
  key: string;
  tz?: string;
}

/**
 * `PUT /me/push`. Unless given, a device hears new posts twice a day and replies and mentions at once,
 * and the admin also join requests and reports.
 */
export interface PushSettings extends PushTarget {
  level?: "digest" | "all" | "replies" | "off";
  requests?: boolean;
  reports?: boolean;
}

/** `POST /me/push/test`: what the relay said of the test note. */
export interface TestPushResult {
  result: "sent" | "gone" | "failed";
  /** The relay's reason, such as `BadDeviceToken`, or `relay-<status>` and `relay-unreachable`. */
  reason?: string;
}

export interface SessionRequest {
  fid: number;
  networkKey: string;
  issued: number;
  nonce: string;
  signature: string;
}

export interface Session {
  token: string;
  expires: number;
}

export interface LinkPreview {
  title?: string;
  description?: string;
  image?: string;
}

export type PostEmbed =
  | { type: "image"; url: string; width: number; height: number; src: string; full: string }
  /** A link to a post on this network comes with that post, or null once it's gone, and no preview. */
  | { type: "link"; url: string; preview?: LinkPreview | null; post?: Post | null }
  | { type: "post"; hash: string; post: Post | null };

export interface Post {
  hash: string;
  fid: number;
  time: number;
  text: string;
  mentions: { fid: number; username: string }[];
  parent: string | null;
  /** Who wrote the post a reply answers, or null for a post. */
  parentFid: number | null;
  /** The post a reply's conversation started from, or null for a post. Older networks leave it out. */
  root?: string | null;
  embeds: PostEmbed[];
  replies: number;
  likes: number;
  liked: boolean;
  deleted: boolean;
  /** The signed message, base64. Missing on a deleted post. */
  message?: string;
  /** Set on a story (Stories, below). Feeds, threads, and activity without `stories=1` never have one. */
  story?: true;
  /**
   * Set on a reply to a story (Stories, below): the story it answers, which its signed message quotes.
   * Kept after the story ends; the story itself isn't, and isn't among `embeds`.
   */
  storyReply?: { fid: number; hash: string };
  /**
   * Unix seconds: when a reply to a story, or a reply under one, goes with its story (since November 30,
   * 2026). Apps hide it from then; the server deletes it within the hour. Absent on everything else.
   */
  ends?: number;
}

/**
 * `GET /keys/{key}`: how a network key that signed a post was approved. `signature` is the device key's
 * Ed25519 signature of the network key approval text, and `deviceApproval` the custody address's
 * EIP-712 signature of the device key. See docs/NETWORK.md, Keys.
 */
export interface KeyApproval {
  fid: number;
  key: string;
  issued: number;
  signature: string;
  deviceKey: string;
  deviceApproval: { issuedAt: number; signature: string };
  /**
   * How the network came to trust the device key. "custody", or left out by an older server: the
   * approval is a custody address's, to check against Optimism. Anything else, such as "invite": the
   * network took the key itself, and there is nobody else to ask.
   */
  how?: string;
}

export interface Member {
  fid: number;
  username: string;
  displayName: string;
  bio: string;
  /** A signed link to the picture's thumb size, or null for a generated picture (pictures.ts). */
  avatar: string | null;
  /** Whether the picture was uploaded here, rather than copied from Farcaster. */
  ownAvatar: boolean;
  role: "admin" | "member";
  joined: number;
  muted: boolean;
}

export interface NetworkInfo {
  name: string;
  icon: string | null;
  retention: "14 days" | "30 days" | "forever";
  /** How many pictures a post can have, besides 2 links or quoted posts. Left out by servers from before November 25, 2026, which take 2 attachments in all. */
  maxPictures?: number;
  /**
   * Whether posts that say @feedback are copied for the admin, and liked by FID 0, named feedback, as the
   * receipt (docs/NETWORK.md, Feedback). Apps offer @feedback first when it's true. Left out by servers
   * from before November 25, 2026, which have no feedback.
   */
  feedback?: boolean;
  /**
   * What a screenshot or screen recording of the network shows in its apps (docs/NETWORK.md, Screenshots):
   * everything, posts without names and pictures, or no posts. Left out by servers from before November 25,
   * 2026, which allow them.
   */
  screenshots?: "allowed" | "names" | "posts";
  /** Set only by a network that takes stories (STORIES=on). */
  stories?: true;
  /** Set only by a network with the Lobby open (LOBBY=on; since November 30, 2026). */
  lobby?: true;
  /** Set too where the Lobby has its live room, GET /lobby/live (since November 30, 2026). */
  lobbyLive?: true;
  /** Set only by a network that lets browsers sign in (WEB=on). */
  web?: true;
  /**
   * Where the admin manages this network from a computer (ADMIN_URL): an `https` address that signs them
   * in itself. Sent only to the admin, and only by a network that has such a place.
   */
  manage?: string;
  you: Member;
}

/** One of `GET /stories`'s stories: a Post with `story`, and whether the viewer watched it. */
export interface Story extends Post {
  story: true;
  seen: boolean;
  /** On your own stories only: how many others watched it. */
  views?: number;
}

/** `GET /stories`: the viewer first, then everyone else by their newest story. Each person's stories run oldest first. */
export interface Stories {
  people: { fid: number; username: string; avatar: string | null; stories: Story[] }[];
}

/** A line in the Lobby (docs/NETWORK.md, Lobby). Not a signed message. `ends` is six hours after `time`, or one for an app without `lobby-6h`. */
export interface LobbyLine {
  id: number;
  fid: number;
  username: string;
  avatar: string | null;
  time: number;
  text: string;
  ends: number;
}

/** `GET /lobby`: the last six hours' lines after `after` (one hour's without `lobby-6h`), oldest first, and who has the room open. */
export interface Lobby {
  lines: LobbyLine[];
  here: { fid: number; username: string; avatar: string | null }[];
}

/**
 * `GET /posts/{hash}/likes`: who liked a post, newest first, without anyone you muted. `next` is the
 * cursor for the page after, or null. Any member may ask about any post but a story.
 */
export interface PostLikers {
  likers: { fid: number; username: string; avatar: string | null; time: number }[];
  next: string | null;
}

/** `GET /stories/{hash}/views`, for the story's author: who watched it, newest first. */
export interface StoryViews {
  viewers: { fid: number; username: string; avatar: string | null; time: number; liked: boolean }[];
  count: number;
}

/**
 * Someone who joined in the window an Activity page covers, for a "sam joined" line placed by `time`.
 * Not you, nor anyone you muted, and only joins since the network started showing them.
 */
export interface FeedJoin {
  fid: number;
  username: string;
  /** A signed link to the picture's thumb size, or null for initials. */
  avatar: string | null;
  time: number;
}

export interface FeedPage {
  posts: Post[];
  /** Always empty since November 27, 2026, when joins moved to Activity. Kept for older apps. */
  joins: FeedJoin[];
  next: string | null;
}

export interface Thread {
  post: Post;
  replies: Post[];
}

/** One conversation in the feed with `threads=1`, placed by its newest post the viewer can see. */
export interface FeedThread {
  /** The post, or its placeholder if it was deleted while it had replies. */
  post: Post;
  /** Its newest reply the viewer can see, after that reply's parent when the parent is another reply: 0 to 2. */
  replies: Post[];
  /** Whether other replies the viewer could see are behind it, for "Show more". Never how many. */
  more: boolean;
}

export interface ThreadsPage {
  items: FeedThread[];
  /** As in FeedPage: always empty. */
  joins: FeedJoin[];
  next: string | null;
}

/**
 * A reply to one of your posts, a post that mentions you, with `quotes=1` a post that quotes yours, or
 * with `storyreplies=1` a reply to one of your stories.
 */
export interface PostActivity {
  kind: "reply" | "mention" | "quote" | "storyReply";
  post: Post;
  /**
   * For a reply, the post it answers; for a quote, your post it quotes; for a story reply, your story
   * while it's live, or null after. With its pictures and none of its other embeds.
   */
  parent: Post | null;
}

/**
 * Likes on one of your posts, with `likes=1`: one item a post, placed by its newest like. Your own like
 * and likes from people you muted don't count.
 */
export interface LikeActivity {
  kind: "like";
  /** The post that was liked, one of yours. */
  post: Post;
  /** For a reply, the post it answers, with its pictures and none of its other embeds. */
  parent: Post | null;
  /** The newest likers, newest first, up to 3. */
  likers: { fid: number; username: string }[];
  /** How many people liked it. */
  count: number;
  /** When the newest like was made. */
  time: number;
}

export type ActivityItem = PostActivity | LikeActivity;

export interface ActivityPage {
  items: ActivityItem[];
  next: string | null;
  /** With `joins=1`: who joined, newest first. Each join is on one page: the one whose items surround it. */
  joins?: FeedJoin[];
  /** With `inbox=1`, for the admin, on the first page: the newest errors and feedback copies, newest first. */
  inbox?: InboxItem[];
  /** With `browsers=1`, on the first page: the browsers signed in to your account in the last 30 days, newest first. */
  browsers?: BrowserNote[];
}

/**
 * A browser one of your devices signed in: "Chrome on Mac signed in", in Activity on every device.
 * A browser asking gets its own key too, and leaves it out.
 */
export interface BrowserNote {
  /** The browser's network key: what `DELETE /me/keys/{key}` signs out. */
  key: string;
  /** The name it was approved with. */
  label: string;
  /** When it was approved, in Unix seconds. */
  added: number;
  /** When it was signed out for good, or null while it can still sign in. */
  ended: number | null;
}

/** An error a member's app showed, or a post that said @feedback, in the admin's Activity. */
export interface InboxItem {
  kind: "error" | "feedback";
  /** An error's number, or the feedback post's hash: the admin pages' item `#e<id>` or `#f<hash>`. */
  id: string;
  time: number;
  fid: number;
  username: string;
  text: string;
  /** An error's request, status, and build, when it had them, such as "POST /messages · 500 · iphone/0.5". */
  detail?: string;
}

/** What `POST /errors` takes: one line, the request it came from, and the status, when there was one. */
export interface AppError {
  message: string;
  request?: string;
  status?: number;
}

export interface UploadedImage {
  id: string;
  url: string;
  width: number;
  height: number;
}

export interface ProfileChange {
  displayName?: string;
  bio?: string;
  /** An uploaded image's ID, or "farcaster" for the Farcaster picture. */
  avatar?: string;
  /** The Farcaster picture, which the app uploaded itself, so the network needn't fetch it. */
  farcasterPicture?: string;
}

/** A link's preview, which the post's author's app read from the page and sends. `image` is an uploaded image's ID. */
export interface SentPreview extends LinkPreview {
  url: string;
}

/**
 * What's new in the Fatline apps, as fatline.tech/updates.json lists it and `GET /updates` passes it on:
 * posted on admin.fatline.tech, newest first. Not this network's: every network's members see the same.
 */
export interface FatlineUpdate {
  id: number;
  /** Where it applies: the iPhone, the web, or both. */
  platforms: ("iphone" | "web")[];
  /** The iPhone build it ships in, if it needs one. */
  build: number | null;
  /** Two to four words, up to 40 characters. */
  headline: string;
  /** Up to 70 characters, or empty. */
  line: string;
  /** When it was posted, in Unix seconds. An edit keeps it. */
  posted: number;
}

export interface UpdatesPage {
  updates: FatlineUpdate[];
}
