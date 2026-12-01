import type { ActivityPage, Post, Thread, ThreadsPage } from "../../../src/protocol/api.ts";
import { ApiError, Offline } from "./api.ts";
import type { Api } from "./api.ts";
import type { Store } from "./store.ts";

/**
 * What this browser has signed and the network hasn't answered for yet. Each is drawn at once, as if
 * it had gone through, and kept on the computer until it does: with no connection it waits, and goes
 * when there's one. A message the network refuses is dropped, which undoes what was drawn.
 */
export interface Pending {
  /** The signed message's hash. */
  id: string;
  kind: "post" | "like" | "unlike" | "remove";
  bytes: Uint8Array;
  /** When it was signed, in Unix seconds. */
  time: number;
  /** A post or reply, as it will read. */
  post?: Post;
  /** What it's about: the post replied to, liked, unliked, or deleted. */
  target?: string;
  /** The network took it. It stays drawn until the next read has it, so nothing flickers. */
  sent?: boolean;
}

export interface Flushed {
  /** What changed in the list: something was sent, or refused. */
  changed: boolean;
  /** Refusals, in the network's words. */
  refused: string[];
  offline: boolean;
}

export class Outbox {
  private readonly store: Store;
  private readonly api: Api;
  private sending: Promise<Flushed> | null = null;

  constructor(store: Store, api: Api) {
    this.store = store;
    this.api = api;
  }

  async list(): Promise<Pending[]> {
    return (await this.store.get<Pending[]>("outbox")) ?? [];
  }

  async add(pending: Pending): Promise<Pending[]> {
    const next = [...(await this.list()), pending];
    await this.store.set("outbox", next);
    return next;
  }

  /** Forgets what the network has taken, once a read has shown it. */
  async settle(): Promise<Pending[]> {
    const next = (await this.list()).filter((pending) => !pending.sent);
    await this.store.set("outbox", next);
    return next;
  }

  /** Sends everything waiting, oldest first, one run at a time. Stops at the first with no connection. */
  flush(): Promise<Flushed> {
    this.sending ??= this.run().finally(() => (this.sending = null));
    return this.sending;
  }

  private async run(): Promise<Flushed> {
    const result: Flushed = { changed: false, refused: [], offline: false };
    for (const pending of await this.list()) {
      if (pending.sent) continue;
      try {
        await this.api.request("POST", "/messages", pending.bytes, { "content-type": "application/octet-stream" });
        await this.update(pending.id, { sent: true });
      } catch (error) {
        if (error instanceof Offline) {
          result.offline = true;
          break;
        }
        // Signed out mid-way: it stays, and goes once this browser is signed in again.
        if (error instanceof ApiError && error.status === 401) throw error;
        await this.update(pending.id, null);
        result.refused.push(error instanceof Error ? error.message : "The network refused that.");
      }
      result.changed = true;
    }
    return result;
  }

  private async update(id: string, patch: Partial<Pending> | null) {
    const list = await this.list();
    await this.store.set("outbox", patch ? list.map((pending) => (pending.id === id ? { ...pending, ...patch } : pending)) : list.filter((pending) => pending.id !== id));
  }
}

/** A post with what's waiting applied to it: a like or unlike of it, a reply to it, its own delete. */
function touched(post: Post, pending: Pending[]): Post {
  let next = post;
  for (const each of pending) {
    if (each.target !== post.hash) continue;
    if (each.kind === "like" && !next.liked) next = { ...next, liked: true, likes: next.likes + 1 };
    if (each.kind === "unlike" && next.liked) next = { ...next, liked: false, likes: Math.max(0, next.likes - 1) };
    if (each.kind === "post") next = { ...next, replies: next.replies + 1 };
    if (each.kind === "remove") next = { ...next, deleted: true, text: "", embeds: [] };
  }
  return next;
}

/** Hashes already in what the network sent, so a message isn't drawn twice once a read has it. */
const known = (posts: Post[]) => new Set(posts.map((post) => post.hash));

/** The feed with what's waiting drawn in: new posts first, and likes, replies' counts, and deletes where they land. */
export function feedWith(feed: ThreadsPage, pending: Pending[]): ThreadsPage {
  if (!pending.length) return feed;
  const have = known(feed.items.flatMap((item) => [item.post, ...item.replies]));
  const posts = pending.filter((each) => each.kind === "post" && each.post && !each.post.parent && !have.has(each.id)).map((each) => ({ post: each.post!, replies: [], more: false }));
  // A reply the network already counted isn't counted again.
  const fresh = pending.filter((each) => !(each.kind === "post" && each.sent && each.post?.parent));
  const items = [...posts.reverse(), ...feed.items]
    .map((item) => ({ ...item, post: touched(item.post, fresh), replies: item.replies.map((reply) => touched(reply, fresh)) }))
    // A deleted post with nothing under it goes; with replies it stays as its placeholder, as the network keeps it.
    .filter((item) => !(item.post.deleted && !item.replies.length && pending.some((each) => each.kind === "remove" && each.target === item.post.hash)));
  return { ...feed, items };
}

/** A post's pane with what's waiting drawn in: new replies last, as the network orders them. */
export function threadWith(thread: Thread, pending: Pending[]): Thread {
  if (!pending.length) return thread;
  const have = known([thread.post, ...thread.replies]);
  const inside = (hash: string | null | undefined) => hash === thread.post.hash || (hash != null && have.has(hash));
  const replies = pending.filter((each) => each.kind === "post" && each.post && inside(each.post.parent) && !have.has(each.id)).map((each) => each.post!);
  const fresh = pending.filter((each) => !(each.kind === "post" && each.sent));
  return { post: touched(thread.post, fresh), replies: [...thread.replies, ...replies].map((reply) => touched(reply, fresh)) };
}

/** Activity's own posts, with likes and deletes of them drawn in. */
export function activityWith(activity: ActivityPage, pending: Pending[]): ActivityPage {
  if (!pending.length) return activity;
  return { ...activity, items: activity.items.map((item) => ({ ...item, post: touched(item.post, pending) })) };
}
