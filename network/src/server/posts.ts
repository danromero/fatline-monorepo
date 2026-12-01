import { joinMentions, STORY_SECONDS } from "../protocol/text.ts";
import { postLinkHosts, storiesOn } from "./env.ts";
import type { Context, Viewer } from "./env.ts";
import type { BrowserNote, FeedJoin } from "../protocol/api.ts";
import { base64url, badRequest, fromBase64url, json, notFound } from "./http.ts";
import { ownPostHash } from "./links.ts";
import { mediaFor, mediaLinks } from "./media.ts";
import type { StoredEmbed } from "./messages.ts";
import { networkOrigin } from "../protocol/approvals.ts";
import { displayUsername, FEEDBACK_FID } from "./identity.ts";
import { usernames, versionTag, versionTagInfo, viewerMutes } from "./store.ts";
import { inbox } from "./errors.ts";

/** Reading posts: the feed, a post with its replies, and activity. */

const PAGE = 50;

export interface PostRow {
  hash: string;
  fid: number;
  time: number;
  parent: string | null;
  parent_fid: number | null;
  /** The conversation's post, for a reply. */
  root: string | null;
  text: string;
  mentions: string;
  embeds: string;
  message: string | null;
  deleted: number | null;
  replies: number;
  likes: number;
  liked: number;
  /** 1 for a story (stories.ts). */
  story: number;
  /** For a reply to a story: the story's hash and author, kept after the story goes. */
  story_reply: string | null;
  story_reply_fid: number | null;
  /** When a reply to a story, or a reply under one, goes with the story (migrations.ts, posts_ending). */
  ends: number | null;
}

/**
 * Posts from FEEDBACK_FID, the admin's replies to feedback (feedback.ts), go only to an app that says it
 * shows them (Viewer.feedbackReplies). They have no signed message, and older apps hide a post that
 * doesn't check out, so every read leaves them out for the rest: feeds, threads, a post by hash,
 * Activity, quoted posts, and reply counts. Stories never have them.
 */
const showsFeedback = (viewer: Viewer) => viewer.feedbackReplies === true;

/** Part of each read's version tag, since the answer differs by it. */
const feedbackTag = (viewer: Viewer) => (showsFeedback(viewer) ? "+feedback" : "");

/**
 * FEEDBACK_FID's replies under `p`, which an app that can't show them doesn't count. A probe of
 * posts_from_feedback, which holds only those, so a post without one reads nothing more.
 */
const FEEDBACK_UNDER = `(SELECT COUNT(*) FROM posts f INDEXED BY posts_from_feedback WHERE f.parent = p.hash AND f.fid = ${FEEDBACK_FID})`;

// Counts are kept on each post (see schema.ts), so reading one doesn't read its replies and likes.
const selectFor = (viewer: Viewer) => `SELECT p.hash, p.fid, p.time, p.parent, p.parent_fid, COALESCE(p.root, p.parent) AS root, p.text, p.mentions, p.embeds, p.message, p.deleted,
  ${showsFeedback(viewer) ? "p.reply_count" : `p.reply_count - ${FEEDBACK_UNDER}`} AS replies, p.like_count AS likes, p.story, p.story_reply, p.story_reply_fid, p.ends,
  EXISTS (SELECT 1 FROM likes l WHERE l.post = p.hash AND l.fid = ?1) AS liked
  FROM posts p`;

export const NOT_MUTED = "p.fid NOT IN (SELECT muted FROM mutes WHERE fid = ?1)";
/** A post, or a reply to someone the viewer hasn't muted. */
const TO_NOBODY_MUTED = "(p.parent_fid IS NULL OR p.parent_fid NOT IN (SELECT muted FROM mutes WHERE fid = ?1))";

/**
 * Posts whose hash is in `?2`, a JSON array. D1 takes at most 100 values in a statement, so a list
 * is one value however long it gets.
 */
const HASH_IN_LIST = "p.hash IN (SELECT value FROM json_each(?2))";

/** Posts by `rest`, a statement's WHERE and what follows it, without FEEDBACK_FID's for an app that can't show them. */
export async function selectPosts(context: Context, viewer: Viewer, rest: string, params: unknown[]) {
  const rows = await context.db.prepare(`${selectFor(viewer)} ${rest}`).bind(viewer.fid, ...params).all<PostRow>();
  return showsFeedback(viewer) ? rows.results : rows.results.filter((row) => row.fid !== FEEDBACK_FID);
}

/**
 * The post an embed quotes: a quote's, or the one a link to a post on this network names, which shows
 * as a quote too, so a post that pasted the link reads like one that quoted it.
 */
export function quotedBy(embed: StoredEmbed, hosts: readonly string[]): string | null {
  if (embed.kind === "post") return embed.hash;
  return embed.kind === "link" ? ownPostHash(embed.url, hosts) : null;
}

/**
 * Turns rows into Posts, with quoted posts filled in. A nested post, such as a quoted one, comes without
 * embeds, or with only its pictures when `pictures` is set, as quoted posts and the post a reply
 * answers in activity do.
 */
export async function postsJSON(context: Context, viewer: Viewer, rows: PostRow[], options: { nested?: boolean; pictures?: boolean; stories?: boolean } = {}) {
  if (rows.length === 0) return [];
  const kept = (embeds: StoredEmbed[]) =>
    options.nested ? (options.pictures ? embeds.filter((embed) => embed.kind === "image") : []) : embeds;
  const quoted = new Map<string, unknown>();
  if (!options.nested && !options.stories) {
    const hashes = [...new Set(rows.flatMap((row) => (JSON.parse(row.embeds) as StoredEmbed[]).flatMap((embed) => {
      const hash = quotedBy(embed, postLinkHosts(context));
      return hash ? [hash] : [];
    })))];
    if (hashes.length > 0) {
      const quotedRows = await selectPosts(context, viewer, `WHERE p.deleted IS NULL AND ${HASH_IN_LIST}`, [JSON.stringify(hashes)]);
      const built = await postsJSON(context, viewer, quotedRows, { nested: true, pictures: true });
      quotedRows.forEach((row, index) => quoted.set(row.hash, built[index]));
    }
  }

  const stored = rows.flatMap((row) => (row.deleted === null ? kept(JSON.parse(row.embeds) as StoredEmbed[]) : []));
  const [names, { images, own }] = await Promise.all([
    options.stories ? Promise.resolve(new Map<number, string>()) : usernames(context),
    mediaFor(
      context,
      stored.flatMap((embed) => (embed.kind === "image" ? [embed.id] : [])),
      options.nested || options.stories ? [] : rows.flatMap((row) => (row.deleted === null && row.embeds.includes('"link"') ? [row.hash] : [])),
    ),
  ]);
  const needsLinks = images.size > 0 || [...own.values()].some((preview) => Boolean(preview.image));
  const links = needsLinks ? await mediaLinks(context) : null;

  return rows.map((row) => {
    const base = { hash: row.hash, fid: row.fid, time: row.time, parent: row.parent, parentFid: row.parent_fid, root: row.root, replies: row.replies };
    if (row.deleted !== null) return { ...base, text: "", mentions: [], embeds: [], likes: 0, liked: false, deleted: true };
    const mentions = JSON.parse(row.mentions) as { fid: number; position: number }[];
    const embeds = kept(JSON.parse(row.embeds) as StoredEmbed[]).flatMap((embed): Record<string, unknown>[] => {
      if (embed.kind === "post") return [{ type: "post", hash: embed.hash, post: quoted.get(embed.hash) ?? null }];
      if (embed.kind === "image") {
        const image = images.get(embed.id);
        return image && links
          ? [{ type: "image", url: embed.url, width: image.width, height: image.height, src: links.link(embed.id, "display"), full: links.link(embed.id, "original") }]
          : [];
      }
      // A link to a post here comes with that post, or null once it's gone, and no preview: the page
      // behind it shows nothing from the post.
      const linked = ownPostHash(embed.url, postLinkHosts(context));
      if (linked) return [{ type: "link", url: embed.url, post: quoted.get(linked) ?? null }];
      // The preview the author's app sent, if any.
      const found = own.get(`${row.hash} ${embed.url}`);
      const preview = found && (found.title || found.description || found.image)
        ? {
            ...(found.title ? { title: found.title } : {}),
            ...(found.description ? { description: found.description } : {}),
            ...(found.image && links ? { image: links.link(found.image, "display") } : {}),
          }
        : null;
      return [{ type: "link", url: embed.url, preview }];
    });
    return {
      ...base,
      text: joinMentions({ text: row.text, fids: mentions.map((mention) => mention.fid), positions: mentions.map((mention) => mention.position) }, names),
      mentions: [...new Set(mentions.map((mention) => mention.fid))].map((fid) => ({ fid, username: displayUsername(fid, names.get(fid) ?? null) })),
      embeds,
      likes: row.likes,
      liked: row.liked === 1,
      deleted: false,
      // FEEDBACK_FID's replies have none: nobody signed them.
      ...(row.message === null ? {} : { message: row.message }),
      ...(row.story ? { story: true } : {}),
      // A reply to a story names it outside its embeds, so older apps read a plain post (docs/NETWORK.md, Stories).
      ...(row.story_reply !== null && row.story_reply_fid !== null ? { storyReply: { fid: row.story_reply_fid, hash: row.story_reply } } : {}),
      // A reply to a story, and each reply under it, goes when the story does: apps show when, and hide it then.
      ...(row.ends !== null ? { ends: row.ends } : {}),
    };
  });
}

function cursorFor(row: { time: number; hash: string }) {
  return base64url(new TextEncoder().encode(`${row.time}:${row.hash}`));
}

function readCursor(text: string | null): { time: number; hash: string } | null {
  if (!text) return null;
  const decoded = fromBase64url(text);
  const match = decoded && /^(\d{1,12}):(0x[0-9a-f]{40})$/.exec(new TextDecoder().decode(decoded));
  if (!match) throw badRequest("That cursor isn't valid.");
  return { time: Number(match[1]), hash: match[2]! };
}

type BuiltPost = Awaited<ReturnType<typeof postsJSON>>[number];
type SkeletonFeed = { posts: BuiltPost[]; joins: FeedJoin[]; next: string | null };
type SkeletonThreads = { items: { post: BuiltPost; replies: BuiltPost[]; more: boolean }[]; joins: FeedJoin[]; next: string | null };

const EMPTY_LIKES: ReadonlySet<string> = new Set();

const skeletonKey = (context: Context, sharedTag: string) => new Request(`${networkOrigin(context.host)}/__skeleton/${sharedTag}`);

async function readSkeleton<T>(context: Context, sharedTag: string): Promise<T | null> {
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  const kept = await cache?.match(skeletonKey(context, sharedTag));
  if (!kept) return null;
  return (await kept.json()) as T;
}

function writeSkeleton(context: Context, sharedTag: string, skeleton: unknown) {
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  if (!cache) return;
  context.waitUntil(
    cache.put(skeletonKey(context, sharedTag), new Response(JSON.stringify(skeleton), {
      headers: { "content-type": "application/json", "cache-control": "max-age=3600" },
    })),
  );
}

function withPostLikes(post: BuiltPost, liked: ReadonlySet<string>): BuiltPost {
  if (post.deleted) return post;
  const embeds = post.embeds.map((embed) =>
    embed.post && typeof embed.post === "object"
      ? { ...embed, post: withPostLikes(embed.post as BuiltPost, liked) }
      : embed,
  );
  return { ...post, embeds, liked: liked.has(post.hash) };
}

function collectPostHashes(posts: readonly BuiltPost[]): string[] {
  const hashes = new Set<string>();
  for (const post of posts) {
    if (post.deleted) continue;
    hashes.add(post.hash);
    for (const embed of post.embeds) {
      const quoted = embed.post as BuiltPost | null | undefined;
      if (quoted && typeof quoted === "object" && !quoted.deleted) hashes.add(quoted.hash);
    }
  }
  return [...hashes];
}

async function likedByViewer(context: Context, fid: number, hashes: string[]): Promise<Set<string>> {
  if (hashes.length === 0) return new Set();
  const { results } = await context.db
    .prepare("SELECT post FROM likes WHERE post IN (SELECT value FROM json_each(?2)) AND fid = ?1")
    .bind(fid, JSON.stringify(hashes))
    .all<{ post: string }>();
  return new Set(results.map((row) => row.post));
}

/**
 * GET /feed. Deleted posts stay out of the feed, even with replies. With `replies=1` replies are in it
 * too, each naming whom it answers in `parentFid`, except replies to someone the viewer muted. An app
 * asks for them once it can show whom a reply answers; one that doesn't ask gets posts alone, as before.
 */
export async function feed(context: Context, viewer: Viewer, request: Request) {
  const parameters = new URL(request.url).searchParams;
  const cursorText = parameters.get("cursor");
  const cursor = readCursor(cursorText);
  if (parameters.get("threads") === "1") return threadedFeed(context, viewer, cursor, cursorText, request);
  const replies = parameters.get("replies") === "1";
  // Nothing changed since the device last read this page: one row read, not the whole feed.
  const { tag, sharedTag } = await versionTagInfo(
    context,
    viewer.fid,
    `feed${replies ? "+replies" : ""}${feedbackTag(viewer)}/${cursorText ?? ""}`,
    { withShared: !replies },
  );
  if (request.headers.get("if-none-match") === tag) return notModified(tag);
  return cachedRead(context, tag, async () => {
    if (!replies && sharedTag) {
      const hit = await readSkeleton<SkeletonFeed>(context, sharedTag);
      if (hit) {
        const liked = await likedByViewer(context, viewer.fid, collectPostHashes(hit.posts));
        return liked.size === 0 ? hit : { ...hit, posts: hit.posts.map((post) => withPostLikes(post, liked)) };
      }
    }
    const rows = await selectPosts(
      context,
      viewer,
      `WHERE ${replies ? TO_NOBODY_MUTED : "p.parent IS NULL"} AND p.story = 0 AND p.deleted IS NULL AND ${NOT_MUTED}
        ${replies && !showsFeedback(viewer) ? `AND p.fid != ${FEEDBACK_FID} AND (p.parent_fid IS NULL OR p.parent_fid != ${FEEDBACK_FID})` : ""}
        ${cursor ? "AND (p.time < ?2 OR (p.time = ?2 AND p.hash < ?3))" : ""}
        ORDER BY p.time DESC, p.hash DESC LIMIT ${PAGE + 1}`,
      cursor ? [cursor.time, cursor.hash] : [],
    );
    const page = rows.slice(0, PAGE);
    const more = rows.length > PAGE;
    // Who joined is in Activity now (`joins=1`). Older apps still read the list here, so it stays, empty.
    const answer: SkeletonFeed = { posts: await postsJSON(context, viewer, page), joins: [], next: more ? cursorFor(page.at(-1)!) : null };
    if (!replies && sharedTag) {
      writeSkeleton(context, sharedTag, { ...answer, posts: answer.posts.map((post) => withPostLikes(post, EMPTY_LIKES)) });
    }
    return answer;
  });
}

/**
 * Who joined between an Activity page's oldest item and the one before it, newest first, for its
 * "sam joined" lines: on the first page everyone newer than its last item, and on the last page
 * everyone back to `joins_after` (migrations.ts), so each join is on one page. Not the viewer, nor
 * anyone they muted. Someone who left or was removed has no row, so their join goes too.
 */
async function joinsFor(context: Context, viewer: Viewer, before: number | null, after: number | null) {
  const { results } = await context.db
    .prepare(`SELECT fid, username, avatar_media, farcaster_media, joined FROM members
      WHERE joined > MAX(COALESCE(?2, 0), COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'joins_after'), 0))
        ${before === null ? "" : "AND joined <= ?3"}
        AND fid != ?1 AND fid NOT IN (SELECT muted FROM mutes WHERE fid = ?1)
      ORDER BY joined DESC, fid DESC LIMIT ${PAGE}`)
    .bind(viewer.fid, after, ...(before === null ? [] : [before]))
    .all<{ fid: number; username: string | null; avatar_media: string | null; farcaster_media: string | null; joined: number }>();
  if (results.length === 0) return [];
  const links = await mediaLinks(context);
  return results.map((row) => {
    const avatar = row.avatar_media ?? row.farcaster_media;
    return { fid: row.fid, username: displayUsername(row.fid, row.username), avatar: avatar ? links.link(avatar, "thumb") : null, time: row.joined };
  });
}

/**
 * The replies the viewer, `?1`, doesn't see in the conversations whose posts are in `?2`, a JSON array:
 * those by someone they muted, and every reply under one, however deep, and for an app that can't show
 * them FEEDBACK_FID's, and every reply under those. Read from those people's own posts, so a viewer who
 * muted no one reads nothing for it.
 */
const goneUnder = (feedback: boolean) => `WITH RECURSIVE gone(hash) AS (
    SELECT p.hash FROM mutes m CROSS JOIN posts p INDEXED BY posts_by_fid_and_root
      WHERE m.fid = ?1 AND p.fid = m.muted AND p.root IN (SELECT value FROM json_each(?2))
    ${feedback ? `UNION SELECT p.hash FROM posts p INDEXED BY posts_by_fid_and_root WHERE p.fid = ${FEEDBACK_FID} AND p.root IN (SELECT value FROM json_each(?2))` : ""}
    UNION
    SELECT c.hash FROM gone g JOIN posts c ON c.parent = g.hash)
  SELECT hash FROM gone`;

async function goneUnderMuted(context: Context, viewer: Viewer, roots: string[]) {
  if (roots.length === 0) return [];
  const mutes = viewerMutes(context, viewer.fid);
  const hasMutes = mutes === undefined ? true : mutes !== "";
  const hideFeedback = !showsFeedback(viewer);
  if (!hasMutes && !hideFeedback) return [];
  if (!hasMutes) {
    const { results } = await context.db
      .prepare(`WITH RECURSIVE gone(hash) AS (
          SELECT p.hash FROM posts p INDEXED BY posts_by_fid_and_root
            WHERE p.fid = ${FEEDBACK_FID} AND p.root IN (SELECT value FROM json_each(?1))
          UNION
          SELECT c.hash FROM gone g JOIN posts c ON c.parent = g.hash)
        SELECT hash FROM gone`)
      .bind(JSON.stringify(roots))
      .all<{ hash: string }>();
    return results.map((row) => row.hash);
  }
  const { results } = await context.db.prepare(goneUnder(hideFeedback)).bind(viewer.fid, JSON.stringify(roots)).all<{ hash: string }>();
  return results.map((row) => row.hash);
}

/**
 * Leaves out `gone` as the statement's parameter `param`, or nothing when it's empty, so a reader who
 * muted no one in these conversations pays nothing for it.
 */
const NOT_GONE = (gone: string[], param: number) => (gone.length > 0 ? `AND p.hash NOT IN (SELECT value FROM json_each(?${param}))` : "");

/** A reply the viewer can see: not deleted, not by someone they muted, not to someone they muted. */
const VISIBLE = `p.deleted IS NULL AND ${NOT_MUTED} AND ${TO_NOBODY_MUTED}`;

/**
 * GET /feed?threads=1. One item per conversation, newest first: the post (its placeholder if it was
 * deleted while it had replies), then its newest reply the viewer can see, after that reply's parent
 * when the parent is another reply, and whether other replies they could see are behind them.
 * docs/FEED-THREADING.md has the rules and the test table.
 *
 * Posts come in order of `active`, their conversation's newest post, which triggers keep (migrations.ts),
 * so a long thread costs one row. Within a page, items go by what the viewer can see, so a reply from
 * someone they muted doesn't move a conversation up past others.
 */
async function threadedFeed(context: Context, viewer: Viewer, cursor: { time: number; hash: string } | null, cursorText: string | null, request: Request) {
  const { tag, sharedTag } = await versionTagInfo(
    context,
    viewer.fid,
    `feed+threads${feedbackTag(viewer)}/${cursorText ?? ""}`,
    { withShared: true },
  );
  if (request.headers.get("if-none-match") === tag) return notModified(tag);
  return cachedRead(context, tag, async () => {
    if (sharedTag) {
      const hit = await readSkeleton<SkeletonThreads>(context, sharedTag);
      if (hit) {
        const allPosts = hit.items.flatMap((item) => [item.post, ...item.replies]);
        const liked = await likedByViewer(context, viewer.fid, collectPostHashes(allPosts));
        return liked.size === 0
          ? hit
          : {
              ...hit,
              items: hit.items.map((item) => ({
                ...item,
                post: withPostLikes(item.post, liked),
                replies: item.replies.map((reply) => withPostLikes(reply, liked)),
              })),
            };
      }
    }
    const { results: found } = await context.db
      // Named, or SQLite takes the parent index for parent IS NULL and sorts every post.
      .prepare(`SELECT p.hash, p.time, p.active, p.deleted, p.reply_count FROM posts p INDEXED BY posts_by_active WHERE p.parent IS NULL AND p.story = 0 AND ${NOT_MUTED}
        ${cursor ? "AND (p.active < ?2 OR (p.active = ?2 AND p.hash < ?3))" : ""} ORDER BY p.active DESC, p.hash DESC LIMIT ${PAGE + 1}`)
      .bind(viewer.fid, ...(cursor ? [cursor.time, cursor.hash] : []))
      .all<{ hash: string; time: number; active: number; deleted: number | null; reply_count: number }>();
    const page = found.slice(0, PAGE);
    const more = found.length > PAGE;
    const next = more ? cursorFor({ time: page.at(-1)!.active, hash: page.at(-1)!.hash }) : null;
    // Who joined is in Activity now (`joins=1`). Older apps still read the list here, so it stays, empty.
    const joins: FeedJoin[] = [];
    if (page.length === 0) {
      const empty: SkeletonThreads = { items: [], joins, next };
      if (sharedTag) writeSkeleton(context, sharedTag, empty);
      return empty;
    }

    // The newest 3 replies the viewer can see in each conversation that has any: the newest, and enough
    // to know whether any are left once it and its parent show.
    // Not replies under someone they muted, however deep.
    const asked = page.filter((row) => row.reply_count > 0).map((row) => row.hash);
    const gone = await goneUnderMuted(context, viewer, asked);
    const { results: recent } = asked.length > 0
      ? await context.db
        .prepare(`SELECT t.value AS root, x.hash, x.parent, x.time FROM json_each(?2) t
          JOIN posts x ON x.hash IN (SELECT p.hash FROM posts p WHERE p.root = t.value AND ${VISIBLE} ${NOT_GONE(gone, 3)}
            ORDER BY p.time DESC, p.hash DESC LIMIT 3)`)
        .bind(viewer.fid, JSON.stringify(asked), ...(gone.length > 0 ? [JSON.stringify(gone)] : []))
        .all<{ root: string; hash: string; parent: string; time: number }>()
      : { results: [] };
    const newestFirst = (a: { time: number; hash: string }, b: { time: number; hash: string }) => b.time - a.time || (b.hash > a.hash ? 1 : -1);
    const latest = new Map<string, { reply: string; parent: string; time: number; others: boolean }>();
    for (const root of asked) {
      const [reply, ...rest] = recent.filter((row) => row.root === root).sort(newestFirst);
      if (reply) latest.set(root, { reply: reply.hash, parent: reply.parent, time: reply.time, others: rest.some((row) => row.hash !== reply.parent) });
    }

    const hashes = page.flatMap((row) => {
      const newest = latest.get(row.hash);
      return [row.hash, ...(newest ? [newest.reply] : []), ...(newest && newest.parent !== row.hash ? [newest.parent] : [])];
    });
    const rows = await selectPosts(context, viewer, `WHERE ${HASH_IN_LIST}`, [JSON.stringify(hashes)]);
    const built = await postsJSON(context, viewer, rows);
    const posts = new Map(rows.map((row, index) => [row.hash, { row, post: built[index]! }]));

    const items = page.flatMap((row) => {
      const post = posts.get(row.hash)?.post;
      const newest = latest.get(row.hash);
      // A placeholder with nothing under it the viewer can see stays out, as a deleted post does.
      if (!post || (!newest && row.deleted !== null)) return [];
      if (!newest) return [{ time: row.time, item: { post, replies: [] as BuiltPost[], more: false } }];
      const parent = newest.parent !== row.hash ? posts.get(newest.parent) : undefined;
      const above = parent ? [parent.post] : [];
      return [{ time: newest.time, item: { post, replies: [...above, posts.get(newest.reply)!.post], more: newest.others } }];
    });
    items.sort((a, b) => b.time - a.time);
    const answer: SkeletonThreads = { items: items.map((entry) => entry.item), joins, next };
    if (sharedTag) {
      writeSkeleton(context, sharedTag, {
        ...answer,
        items: answer.items.map((item) => ({
          ...item,
          post: withPostLikes(item.post, EMPTY_LIKES),
          replies: item.replies.map((reply) => withPostLikes(reply, EMPTY_LIKES)),
        })),
      });
    }
    return answer;
  });
}

export const notModified = (tag: string) => new Response(null, { status: 304, headers: { etag: tag, "cache-control": "no-store" } });

/** GET /posts/{hash}. */
/**
 * Replies come this many to a page, newest page first, oldest first within it, so an app that reads
 * one page shows the latest replies, as people expect. `next` goes back to older ones.
 */
const REPLIES_PAGE = 200;

export async function thread(context: Context, viewer: Viewer, hash: string, request: Request) {
  const cursorText = new URL(request.url).searchParams.get("cursor");
  const cursor = readCursor(cursorText);
  const tag = await versionTag(context, viewer.fid, `thread/${hash}${feedbackTag(viewer)}/${cursorText ?? ""}`);
  if (request.headers.get("if-none-match") === tag) return notModified(tag);
  return cachedRead(context, tag, async () => {
    const [row] = await selectPosts(context, viewer, "WHERE p.hash = ?2", [hash]);
    // A story has no page of its own: it's read with GET /stories, and only while it's live.
    if (!row || row.story) throw notFound("That post isn't here.");
    // A post comes with its whole conversation, replies to replies too; a reply with the replies to it.
    // Not those by someone the viewer muted, or anything under one.
    const under = row.parent === null ? "p.root = ?2" : "p.parent = ?2";
    const gone = await goneUnderMuted(context, viewer, [row.root ?? row.hash]);
    const params: unknown[] = [hash, ...(gone.length > 0 ? [JSON.stringify(gone)] : [])];
    const at = params.length + 2;
    const replies = await selectPosts(
      context,
      viewer,
      `WHERE ${under} AND ${NOT_MUTED} ${NOT_GONE(gone, 3)} ${cursor ? `AND (p.time < ?${at} OR (p.time = ?${at} AND p.hash < ?${at + 1}))` : ""}
        ORDER BY p.time DESC, p.hash DESC LIMIT ${REPLIES_PAGE + 1}`,
      [...params, ...(cursor ? [cursor.time, cursor.hash] : [])],
    );
    const page = replies.slice(0, REPLIES_PAGE);
    const next = replies.length > REPLIES_PAGE ? cursorFor(page.at(-1)!) : null;
    const [post, ...rest] = await postsJSON(context, viewer, [row, ...page.reverse()]);
    return { post, replies: rest, next };
  });
}

/**
 * An answer built once per version and kept in Cloudflare's cache under its tag, so a device that
 * polls without If-None-Match also costs a row while nothing has changed. The tag names the viewer,
 * and nothing serves the cache's addresses, so no one gets another member's answer.
 */
export async function cachedRead(context: Context, tag: string, build: () => Promise<unknown>): Promise<Response> {
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  const key = new Request(`${networkOrigin(context.host)}/__answers/${tag.replaceAll('"', "")}`);
  const headers = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", etag: tag };
  const kept = await cache?.match(key);
  if (kept) return new Response(kept.body, { headers });
  const text = JSON.stringify(await build());
  if (cache) context.waitUntil(cache.put(key, new Response(text, { headers: { "content-type": "application/json", "cache-control": "max-age=3600" } })));
  return new Response(text, { headers });
}

type ActivityRow = { kind: "reply" | "mention" | "like" | "quote" | "storyReply"; hash: string; time: number; quoted?: string };

/** A like by someone other than the viewer, `?1`, and not by someone they muted. */
const LIKED_BY_OTHERS = (like: string) => `${like}.fid != ?1 AND ${like}.fid NOT IN (SELECT muted FROM mutes WHERE fid = ?1)`;

/** How many of a post's newest likers a like item names. */
const LIKERS = 3;

/**
 * Who liked each of `hashes`, newest first, sorted here rather than by D1, which counts a sort's rows
 * as read. When the viewer has muted nobody, only the newest LIKERS per post are fetched and total
 * non-self likes come from `post.likes - post.liked`.
 */
async function likersOf(context: Context, viewer: Viewer, hashes: string[], hasMutes: boolean) {
  const likers = new Map<string, number[]>();
  if (hashes.length === 0) return likers;
  const likeRows = hasMutes
    ? await context.db
      .prepare(`SELECT l.post, l.fid, l.time FROM likes l WHERE l.post IN (SELECT value FROM json_each(?2)) AND ${LIKED_BY_OTHERS("l")}`)
      .bind(viewer.fid, JSON.stringify(hashes))
      .all<{ post: string; fid: number; time: number }>()
    : await context.db
      .prepare(`SELECT j.value AS post, l.fid, l.time FROM json_each(?2) j
        JOIN likes l ON l.rowid IN (
          SELECT l2.rowid FROM likes l2 INDEXED BY likes_by_post_and_time
          WHERE l2.post = j.value AND l2.fid != ?1
          ORDER BY l2.time DESC, l2.fid DESC LIMIT ${LIKERS}
        )`)
      .bind(viewer.fid, JSON.stringify(hashes))
      .all<{ post: string; fid: number; time: number }>();
  for (const row of likeRows.results.sort((a, b) => b.time - a.time || b.fid - a.fid)) {
    const fids = likers.get(row.post);
    if (fids) fids.push(row.fid);
    else likers.set(row.post, [row.fid]);
  }
  return likers;
}

/**
 * GET /activity: replies to your posts and mentions of you, newest first. With `likes=1`, likes on your
 * posts too, one item a post, placed by its newest like, without your own likes or those of people you
 * muted. With `quotes=1`, posts and replies that quote yours, each with your post it quotes. An app asks
 * for each once it can show them; one that doesn't ask gets replies and mentions, as before. With
 * `joins=1`, who joined in the stretch the page covers (`joinsFor`), beside the items: the feed had
 * them until November 27, 2026.
 */
export async function activity(context: Context, viewer: Viewer, request: Request) {
  const parameters = new URL(request.url).searchParams;
  const cursorText = parameters.get("cursor");
  const cursor = readCursor(cursorText);
  const likes = parameters.get("likes") === "1";
  const quotes = parameters.get("quotes") === "1";
  // Likes on stories come only to an app that asks with `stories=1`, on a network that has them.
  const storyLikes = storiesOn(context.env) && parameters.get("stories") === "1";
  // Replies to your stories, as their own kind, only to an app that asks with `storyreplies=1`.
  const storyReplies = storiesOn(context.env) && parameters.get("storyreplies") === "1";
  // The admin's errors and feedback copies, with the first page, for an app that asks (errors.ts).
  const withInbox = parameters.get("inbox") === "1" && viewer.role === "admin" && cursorText === null;
  // The browsers the member's devices signed in lately, with the first page, for an app that asks.
  const withBrowsers = parameters.get("browsers") === "1" && cursorText === null;
  const withJoins = parameters.get("joins") === "1";
  const { tag, mutes } = await versionTagInfo(context, viewer.fid,
    `activity${likes ? "+likes" : ""}${quotes ? "+quotes" : ""}${storyLikes ? "+stories" : ""}${storyReplies ? "+storyreplies" : ""}${withInbox ? "+inbox" : ""}${withBrowsers ? "+browsers" : ""}${withJoins ? "+joins" : ""}${feedbackTag(viewer)}/${cursorText ?? ""}`,
    { scope: "activity", inbox: withInbox, browsers: withBrowsers });
  if (request.headers.get("if-none-match") === tag) return notModified(tag);
  return cachedRead(context, tag, async () => {
    const hasMutes = mutes !== "";
    // Replies to you and mentions of you, each read newest first by its own index and stopped at a page,
    // then merged in the order a single list would have. The lists go to D1 in one batch, one round trip.
    const params = [viewer.fid, ...(cursor ? [cursor.time, cursor.hash] : [])];
    const lists = [
      context.db.prepare(`SELECT 'reply' AS kind, hash, time FROM posts WHERE parent_fid = ?1 AND fid != ?1 AND deleted IS NULL
          ${showsFeedback(viewer) ? "" : `AND fid != ${FEEDBACK_FID}`}
          AND fid NOT IN (SELECT muted FROM mutes WHERE fid = ?1) ${cursor ? "AND (time < ?2 OR (time = ?2 AND hash < ?3))" : ""}
        ORDER BY time DESC, hash DESC LIMIT ${PAGE + 1}`),
      context.db.prepare(`SELECT 'mention' AS kind, post AS hash, time FROM mentions WHERE fid = ?1
          AND author NOT IN (SELECT muted FROM mutes WHERE fid = ?1) ${cursor ? "AND (time < ?2 OR (time = ?2 AND post < ?3))" : ""}
        ORDER BY time DESC, post DESC LIMIT ${PAGE + 1}`),
      // Likes on your posts: when you've muted nobody, read liked posts straight from posts_by_fid_last_like;
      // when you have mutes, read likes so muted likers' timestamps are excluded.
      ...(likes
        ? [hasMutes
            ? context.db.prepare(`SELECT 'like' AS kind, l.post AS hash, l.time FROM likes l WHERE l.post_fid = ?1 AND ${LIKED_BY_OTHERS("l")}
                ${storiesOn(context.env) && !storyLikes ? "AND NOT EXISTS (SELECT 1 FROM posts s WHERE s.hash = l.post AND s.story = 1)" : ""}
                AND (l.time, l.fid) = (SELECT n.time, n.fid FROM likes n WHERE n.post = l.post AND ${LIKED_BY_OTHERS("n")}
                  ORDER BY n.time DESC, n.fid DESC LIMIT 1)
                ${cursor ? "AND (l.time < ?2 OR (l.time = ?2 AND l.post < ?3))" : ""}
              ORDER BY l.time DESC, l.post DESC LIMIT ${PAGE + 1}`)
            : context.db.prepare(`SELECT 'like' AS kind, p.hash AS hash, p.last_like_time AS time
                FROM posts p INDEXED BY posts_by_fid_last_like
                WHERE p.fid = ?1 AND p.last_like_time IS NOT NULL AND p.deleted IS NULL
                  ${storiesOn(context.env) && !storyLikes ? "AND p.story = 0" : ""}
                  ${cursor ? "AND (p.last_like_time < ?2 OR (p.last_like_time = ?2 AND p.hash < ?3))" : ""}
                ORDER BY p.last_like_time DESC, p.hash DESC LIMIT ${PAGE + 1}`)]
        : []),
      // Posts and replies quoting yours, by their own index. Quoting yourself never counts (messages.ts).
      ...(quotes
        ? [context.db.prepare(`SELECT 'quote' AS kind, post AS hash, time, quoted FROM quotes WHERE quoted_fid = ?1
            AND author NOT IN (SELECT muted FROM mutes WHERE fid = ?1) ${cursor ? "AND (time < ?2 OR (time = ?2 AND post < ?3))" : ""}
          ORDER BY time DESC, post DESC LIMIT ${PAGE + 1}`)]
        : []),
      // Replies to your stories, by posts_story_replies. They stay once the story goes, without it.
      ...(storyReplies
        ? [context.db.prepare(`SELECT 'storyReply' AS kind, hash, time, story_reply AS quoted FROM posts INDEXED BY posts_story_replies
            WHERE story_reply_fid = ?1 AND deleted IS NULL AND fid != ?1
            AND fid NOT IN (SELECT muted FROM mutes WHERE fid = ?1) ${cursor ? "AND (time < ?2 OR (time = ?2 AND hash < ?3))" : ""}
          ORDER BY time DESC, hash DESC LIMIT ${PAGE + 1}`)]
        : []),
    ];
    const read = await context.db.batch<ActivityRow>(lists.map((list) => list.bind(...params)));
    const newest = (a: ActivityRow, b: ActivityRow) =>
      b.time - a.time || (b.hash > a.hash ? 1 : b.hash < a.hash ? -1 : 0) || (b.kind > a.kind ? 1 : b.kind < a.kind ? -1 : 0);
    const items = { results: read.flatMap((list) => list.results).sort(newest).slice(0, PAGE + 1) };
    const page = items.results.slice(0, PAGE);
    // A reply that also mentions or quotes you shows once, as a reply, and a post that quotes and mentions
    // you, as a quote. A liked post is always yours, so it's never one of those.
    const seen = new Set<string>();
    const unique = page.filter((item) => !seen.has(item.hash) && seen.add(item.hash));
    const hashes = unique.map((item) => item.hash);
    const rows = hashes.length
      ? await selectPosts(context, viewer, `WHERE ${HASH_IN_LIST}`, [JSON.stringify(hashes)])
      : [];
    // A reply comes with the post it answers, so an app can quote it, and a quote with your post it
    // quotes: its pictures, for a thumbnail, and none of its other embeds.
    const quotedOf = new Map(unique.flatMap((item) => ((item.kind === "quote" || item.kind === "storyReply") && item.quoted ? [[item.hash, item.quoted] as const] : [])));
    const parentHashes = [...new Set([...rows.flatMap((row) => (row.parent ? [row.parent] : [])), ...quotedOf.values()])];
    const likedHashes = unique.flatMap((item) => (item.kind === "like" ? [item.hash] : []));
    // The posts, the posts above them, and the likers need nothing from each other, so they're read at once.
    const [posts, [parentRows, parentPosts], likers] = await Promise.all([
      postsJSON(context, viewer, rows),
      (async () => {
        // A story only while it's live: a reply to one keeps its place without it once it ends.
        const above = parentHashes.length
          ? (await selectPosts(context, viewer, `WHERE ${HASH_IN_LIST}`, [JSON.stringify(parentHashes)]))
            .filter((row) => !row.story || (row.deleted === null && row.time > context.now - STORY_SECONDS))
          : [];
        return [above, await postsJSON(context, viewer, above, { nested: true, pictures: true })] as const;
      })(),
      likersOf(context, viewer, likedHashes, hasMutes),
    ]);
    const byHash = new Map(rows.map((row, index) => [row.hash, posts[index]]));
    const parents = new Map(parentRows.map((row, index) => [row.hash, parentPosts[index]]));
    const parentOf = new Map(rows.map((row) => {
      const above = quotedOf.get(row.hash) ?? row.parent;
      return [row.hash, above ? (parents.get(above) ?? null) : null];
    }));
    const names = likers.size ? await usernames(context) : new Map<number, string>();
    return {
      items: unique.flatMap((item): Record<string, unknown>[] => {
        const post = byHash.get(item.hash);
        if (!post) return [];
        const parent = parentOf.get(item.hash) ?? null;
        if (item.kind !== "like") return [{ kind: item.kind, post, parent }];
        // Deleted, or every like taken back, since the page was read.
        const fids = likers.get(item.hash) ?? [];
        if (post.deleted || fids.length === 0) return [];
        // The receipt for a post that said @feedback comes from FEEDBACK_FID, which no member is, named feedback.
        const people = fids.slice(0, LIKERS).map((fid) => ({ fid, username: displayUsername(fid, names.get(fid) ?? null) }));
        const count = hasMutes ? fids.length : Math.max(fids.length, post.likes - (post.liked ? 1 : 0));
        return [{ kind: item.kind, post, parent, likers: people, count, time: item.time }];
      }),
      next: items.results.length > PAGE ? cursorFor(page.at(-1)!) : null,
      ...(withJoins ? { joins: await joinsFor(context, viewer, cursor?.time ?? null, items.results.length > PAGE ? page.at(-1)!.time : null) } : {}),
      ...(withInbox ? { inbox: await inbox(context) } : {}),
      ...(withBrowsers ? { browsers: await browsers(context, viewer) } : {}),
    };
  });
}

/** How long a browser's sign-in stays in Activity: as long as the session it made could last. */
const BROWSER_NOTE_SECONDS = 30 * 24 * 60 * 60;

/**
 * The member's keys that were approved with a name, which is what a browser's are, newest first: the
 * line "Chrome on Mac signed in" on every device. One that was signed out since stays, with when, so
 * a browser can't sign in, read, and leave no trace. The asking browser's own key is among them.
 */
async function browsers(context: Context, viewer: Viewer): Promise<BrowserNote[]> {
  const { results } = await context.db
    .prepare(`SELECT key, label, added, revoked FROM network_keys
      WHERE fid = ?1 AND label IS NOT NULL AND added > ?2 ORDER BY added DESC, key LIMIT 10`)
    .bind(viewer.fid, context.now - BROWSER_NOTE_SECONDS)
    .all<{ key: string; label: string; added: number; revoked: number | null }>();
  return results.map((row) => ({ key: row.key, label: row.label, added: row.added, ended: row.revoked }));
}
