import { blake3 } from "@noble/hashes/blake3.js";
import { fromHex, Protobuf, toHex } from "./protobuf.ts";
import {
  byteLength, characterCount, joinMentions, MAX_CHARACTERS, MAX_LINKS, MAX_PICTURES, MAX_STORY_CHARACTERS, MAX_TEXT_BYTES, MAX_URL_BYTES, splitMentions, STORY_MARK,
} from "./text.ts";

/** Message types a network accepts. Farcaster's numbers. */
export const MessageType = { castAdd: 1, castRemove: 2, reactionAdd: 3, reactionRemove: 4 } as const;
export type MessageType = (typeof MessageType)[keyof typeof MessageType];

const BODY_FIELD = { 1: 5, 2: 6, 3: 7, 4: 7 } as const;
const LIKE = 1;

/** Holds the private key out of reach. Only ever asked to sign a message hash. */
export interface Signer {
  publicKey: Uint8Array;
  sign(hash: Uint8Array): Promise<Uint8Array>;
}

export interface SignedMessage {
  type: MessageType;
  fid: number;
  timestamp: number;
  hash: string;
  bytes: Uint8Array;
}

/** A post or reply on this network, by its author's FID and hash. */
export interface PostRef {
  fid: number;
  hash: string;
}

export type Embed = { url: string } | { post: PostRef };

export interface Draft {
  /** What was typed, with mentions as @username. */
  text: string;
  /** Lowercase usernames of members who can be mentioned, and their FIDs. */
  handles?: Map<string, number>;
  embeds?: Embed[];
  /** Set for a reply, to a post or another reply. */
  parent?: PostRef;
}

export class DraftError extends Error {}

export function farcasterTime(date: Date = new Date()): number {
  const seconds = Math.floor(date.getTime() / 1000) - 1_609_459_200;
  if (seconds <= 0 || seconds > 0xffffffff) throw new RangeError("The clock is wrong");
  return seconds;
}

/** Signs any body as a network message. The make functions below check their input first. Tests use this to send what they'd refuse. */
export async function signMessage(type: MessageType, body: Uint8Array, fid: number, signer: Signer, date: Date = new Date()): Promise<SignedMessage> {
  const timestamp = farcasterTime(date);
  const data = new Protobuf();
  data.integer(1, type);
  data.integer(2, fid);
  data.integer(3, timestamp);
  // No network field: 0, which no Farcaster node accepts.
  data.bytes(BODY_FIELD[type], body);

  const digest = blake3(data.data, { dkLen: 20 });
  const message = new Protobuf();
  message.bytes(1, data.data);
  message.bytes(2, digest);
  message.integer(3, 1); // BLAKE3
  message.bytes(4, await signer.sign(digest));
  message.integer(5, 1); // Ed25519
  message.bytes(6, signer.publicKey);
  message.bytes(7, data.data);
  return { type, fid, timestamp, hash: toHex(digest), bytes: message.data };
}

function castId(ref: PostRef): Uint8Array {
  const hash = fromHex(ref.hash.toLowerCase());
  if (hash?.length !== 20) throw new DraftError("A post's hash is 20 bytes");
  const id = new Protobuf();
  id.integer(1, ref.fid);
  id.bytes(2, hash);
  return id.data;
}

function checkURL(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new DraftError("Not a link");
  }
  if (parsed.protocol !== "https:") throw new DraftError("Links must use https");
  if (byteLength(url) > MAX_URL_BYTES) throw new DraftError("Link too long");
}

/** A post, or a reply when `draft.parent` is set. Applies the rules in docs/NETWORK.md that a client can check. */
export async function makePost(fid: number, draft: Draft, signer: Signer, date: Date = new Date()): Promise<SignedMessage> {
  const embeds = draft.embeds ?? [];
  const pictures = embeds.filter((embed) => "url" in embed && isImageURL(embed.url)).length;
  if (pictures > MAX_PICTURES) throw new DraftError("At most 10 pictures");
  if (embeds.length - pictures > MAX_LINKS) throw new DraftError("At most 2 links or quoted posts");
  const split = splitMentions(draft.text, draft.handles ?? new Map());
  const usernames = new Map([...(draft.handles ?? new Map())].map(([name, id]) => [id, name]));
  if (characterCount(joinMentions(split, usernames)) > MAX_CHARACTERS) throw new DraftError("Over 280 characters");
  if (byteLength(split.text) > MAX_TEXT_BYTES) throw new DraftError("Text too long");
  if (draft.text.trim() === "" && embeds.length === 0) throw new DraftError("Nothing to post");

  const fids = new Protobuf();
  split.fids.forEach((id) => fids.packed(id));
  const positions = new Protobuf();
  split.positions.forEach((position) => positions.packed(position));

  // Field order and the always-present packed fields match the Farcaster SDK's encoding.
  const body = new Protobuf();
  body.bytes(2, fids.data);
  if (draft.parent) body.bytes(3, castId(draft.parent));
  // Left out when empty, as the SDK does.
  if (split.text !== "") body.string(4, split.text);
  body.bytes(5, positions.data);
  for (const embed of embeds) {
    const encoded = new Protobuf();
    if ("url" in embed) {
      checkURL(embed.url);
      encoded.string(1, embed.url);
    } else {
      encoded.bytes(2, castId(embed.post));
    }
    body.bytes(6, encoded.data);
  }
  return signMessage(MessageType.castAdd, body.data, fid, signer, date);
}

/** A story: one line of text, one of the network's own images (`imageURL`), or both. */
export interface StoryDraft {
  text?: string;
  image?: string;
}

/**
 * A story (docs/NETWORK.md, Stories): text (4), at most one image (6), and STORY_MARK as its
 * `parent_url` (7), which the signature covers. No mentions, parent, links, or quotes.
 */
export async function makeStory(fid: number, draft: StoryDraft, signer: Signer, date: Date = new Date()): Promise<SignedMessage> {
  const text = draft.text ?? "";
  if (/[\r\n\u2028\u2029]/.test(text)) throw new DraftError("A story is one line");
  if (characterCount(text) > MAX_STORY_CHARACTERS) throw new DraftError("Over 140 characters");
  if (byteLength(text) > MAX_TEXT_BYTES) throw new DraftError("Text too long");
  if (text.trim() === "" && !draft.image) throw new DraftError("Nothing to post");
  if (draft.image && !isImageURL(draft.image)) throw new DraftError("A story's picture is one uploaded to the network");

  const body = new Protobuf();
  if (text !== "") body.string(4, text);
  if (draft.image) {
    checkURL(draft.image);
    const encoded = new Protobuf();
    encoded.string(1, draft.image);
    body.bytes(6, encoded.data);
  }
  body.string(7, STORY_MARK);
  return signMessage(MessageType.castAdd, body.data, fid, signer, date);
}

/** Deletes one of your own posts or replies. */
export async function makeRemoval(fid: number, target: string, signer: Signer, date: Date = new Date()): Promise<SignedMessage> {
  const hash = fromHex(target.toLowerCase());
  if (hash?.length !== 20) throw new DraftError("A post's hash is 20 bytes");
  const body = new Protobuf();
  body.bytes(1, hash);
  return signMessage(MessageType.castRemove, body.data, fid, signer, date);
}

function reaction(target: PostRef) {
  const body = new Protobuf();
  body.integer(1, LIKE);
  body.bytes(2, castId(target));
  return body.data;
}

export const makeLike = (fid: number, target: PostRef, signer: Signer, date: Date = new Date()) =>
  signMessage(MessageType.reactionAdd, reaction(target), fid, signer, date);

export const makeUnlike = (fid: number, target: PostRef, signer: Signer, date: Date = new Date()) =>
  signMessage(MessageType.reactionRemove, reaction(target), fid, signer, date);

/** The address an image takes inside a signed message. */
export const imageURL = (host: string, id: string) => `https://${host}/m/${id}`;

/** The path of an image uploaded to a network, `/m/<id>`. Only the network's own host makes it one. */
const IMAGE_PATH = /^\/m\/([A-Za-z0-9_-]{1,64})$/;

/** Whether a link has an uploaded image's form, on any host: a client's count, which the server makes exact. */
function isImageURL(url: string): boolean {
  try {
    return IMAGE_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}
