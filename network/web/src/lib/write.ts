import type { Member, Post, PostEmbed } from "../../../src/protocol/api.ts";
import { makeLike, makePost, makeRemoval, makeUnlike } from "../../../src/protocol/messages.ts";
import type { Embed, Signer } from "../../../src/protocol/messages.ts";
import { byteLength, characterCount, MAX_CHARACTERS, MAX_LINKS, MAX_PICTURES, MAX_URL_BYTES } from "../../../src/protocol/text.ts";
import type { Key } from "./keys.ts";
import type { Pending } from "./outbox.ts";

/**
 * What this browser signs: posts, replies, likes, and deletes, as the same messages the apps send
 * (docs/NETWORK.md, Messages). Loaded the first time something is written, so reading never waits for it.
 */

export { characterCount, MAX_CHARACTERS, MAX_PICTURES };

/** The browser's network key as a signer. Its private half signs here and can't be read out. */
export const signer = (key: Key): Signer => ({
  publicKey: key.publicKey,
  sign: async (hash) => new Uint8Array(await crypto.subtle.sign("Ed25519", key.pair.privateKey, hash as Uint8Array<ArrayBuffer>)),
});

/** A picture already uploaded to this network: its address inside a message, and what to draw until the network's answer has it. */
export interface Picture {
  url: string;
  width: number;
  height: number;
  /** A local copy to show meanwhile. */
  preview: string;
}

export interface Draft {
  text: string;
  pictures: Picture[];
  /** The post this replies to. */
  parent?: Post;
}

/** The https links typed into a post, up to the two a post can carry, so a link to a post here shows as a quote. */
export function linksIn(text: string): string[] {
  const found = text.match(/https:\/\/[^\s]+/g) ?? [];
  return [...new Set(found.map((url) => url.replace(/[.,;:!?)\]]+$/, "")))].filter((url) => byteLength(url) <= MAX_URL_BYTES).slice(0, MAX_LINKS);
}

/** A signed post or reply, with the post as it will read, so it's on screen before the network has it. */
export async function composePost(fid: number, key: Key, draft: Draft, members: Member[], now = new Date()): Promise<Pending> {
  const handles = new Map(members.map((member) => [member.username.toLowerCase(), member.fid]));
  const text = draft.text.trim();
  const embeds: Embed[] = [...draft.pictures.map((picture) => ({ url: picture.url })), ...linksIn(text).map((url) => ({ url }))];
  const parent = draft.parent ? { fid: draft.parent.fid, hash: draft.parent.hash } : undefined;
  const message = await makePost(fid, { text, handles, embeds, parent }, signer(key), now);
  const mentions = [...text.matchAll(/@([A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)/g)].flatMap((match) => {
    const mentioned = handles.get(match[1]!.toLowerCase());
    return mentioned ? [{ fid: mentioned, username: match[1]!.toLowerCase() }] : [];
  });
  const shown: PostEmbed[] = draft.pictures.map((picture) => ({ type: "image", url: picture.url, width: picture.width, height: picture.height, src: picture.preview, full: picture.preview }));
  const post: Post = {
    hash: message.hash, fid, time: Math.floor(now.getTime() / 1000), text, mentions,
    parent: draft.parent?.hash ?? null, parentFid: draft.parent?.fid ?? null, root: draft.parent ? (draft.parent.root ?? draft.parent.hash) : null,
    embeds: shown, replies: 0, likes: 0, liked: false, deleted: false,
  };
  return { id: message.hash, kind: "post", bytes: message.bytes, time: post.time, post, target: draft.parent?.hash };
}

/** A signed like, or the unlike that takes it back. */
export async function composeLike(fid: number, key: Key, post: Post, like: boolean, now = new Date()): Promise<Pending> {
  const message = await (like ? makeLike : makeUnlike)(fid, { fid: post.fid, hash: post.hash }, signer(key), now);
  return { id: message.hash, kind: like ? "like" : "unlike", bytes: message.bytes, time: Math.floor(now.getTime() / 1000), target: post.hash };
}

/** A signed delete of one of this member's own posts. */
export async function composeRemoval(fid: number, key: Key, post: Post, now = new Date()): Promise<Pending> {
  const message = await makeRemoval(fid, post.hash, signer(key), now);
  return { id: message.hash, kind: "remove", bytes: message.bytes, time: Math.floor(now.getTime() / 1000), target: post.hash };
}
