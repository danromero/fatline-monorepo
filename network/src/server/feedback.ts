import { hasStrayMarks, joinMentions, reversesText } from "../protocol/text.ts";
import { postLinkHosts } from "./env.ts";
import type { Context, Viewer } from "./env.ts";
import { problem, sha256Hex, TEXT, textField } from "./http.ts";
import { displayUsername, FEEDBACK_FID, FEEDBACK_NAME } from "./identity.ts";
import { ownPostHash } from "./links.ts";
import { collect } from "./media.ts";
import type { StoredEmbed } from "./messages.ts";
import { notifyPost } from "./push.ts";
import { logStatement, settings, usernames } from "./store.ts";

/**
 * Feedback (docs/NETWORK.md, Feedback). With the admin's setting on, a post or reply whose text says
 * @feedback is copied for the admin: it, every post above it, the posts they quote or link to, and their pictures.
 * FEEDBACK_FID likes it, as the receipt. The copy outlives the post: retention, its author deleting
 * it, or their leaving take the post and the like, not the copy. Only an admin deletes a copy. The
 * posts above it and those it quotes are other members', so when one of them goes, it goes from the
 * copy too, with its pictures (migrations.ts, feedback_posts).
 *
 * Once a fix is out, the admin can answer a copy once: replyToFeedback posts a reply under the post as
 * FEEDBACK_FID, unsigned, and only apps that say they can show one get it (posts.ts, FROM_FEEDBACK).
 */

/** The FID the receipt's like and the admin's replies come from, and its name (identity.ts). */
export { FEEDBACK_FID, FEEDBACK_NAME };

/**
 * @feedback as plain text, starting the post: a post written to send feedback, not one that mentions it
 * on the way (the owner, November 30, 2026). It isn't a member, so an app leaves it in the text. A member
 * who happened to be named feedback would be a real mention, which takes the name out of the text, so it
 * can't match.
 */
const FEEDBACK_TEXT = /^\s*@feedback(?![A-Za-z0-9_-])/i;
/** Copies a day per member. Past that, a post with @feedback is an ordinary post: no copy, no like. */
export const DAILY_SAVES = 20;
/** The most posts above one that are copied with it, from its parent up. */
const MOST_ABOVE = 20;
const DAY = 24 * 60 * 60;

export const saysFeedback = (text: string) => FEEDBACK_TEXT.test(text);

/** One post in a copy, as it read when saved. `depth` is 0 for the post, 1 for its parent and up, -1 for a quoted post. */
export interface SavedPost {
  hash: string;
  fid: number;
  username: string;
  time: number;
  text: string;
  depth: number;
  pictures: string[];
  links: string[];
  /** A placeholder: deleted, with replies still under it. */
  gone: boolean;
}

interface Row {
  hash: string;
  fid: number;
  time: number;
  text: string;
  mentions: string;
  embeds: string;
  deleted: number | null;
  depth: number;
}

/**
 * Copies a post that says @feedback, when the setting is on and its author hasn't used the day's
 * copies, and likes it as FEEDBACK_FID. Answers whether it saved one. Called once the post is in.
 */
export async function saveFeedback(context: Context, post: { hash: string; fid: number }): Promise<boolean> {
  if (!(await settings(context)).feedback) return false;
  const db = context.db;
  const today = await db.prepare("SELECT COUNT(*) AS n FROM feedback WHERE fid = ? AND saved > ?").bind(post.fid, context.now - DAY)
    .first<{ n: number }>();
  if ((today?.n ?? 0) >= DAILY_SAVES) return false;

  // The post and each one above it, in one read.
  const chain = await db
    .prepare(`WITH RECURSIVE chain (hash, depth) AS (
        SELECT ?1, 0
        UNION ALL SELECT p.parent, c.depth + 1 FROM chain c JOIN posts p ON p.hash = c.hash WHERE p.parent IS NOT NULL AND c.depth < ${MOST_ABOVE})
      SELECT p.hash, p.fid, p.time, p.text, p.mentions, p.embeds, p.deleted, c.depth FROM chain c JOIN posts p ON p.hash = c.hash ORDER BY c.depth`)
    .bind(post.hash)
    .all<Row>();
  const rows = chain.results;
  if (rows[0]?.hash !== post.hash || rows[0].deleted !== null) return false;
  const embedsOf = (row: Row) => (row.deleted === null ? (JSON.parse(row.embeds) as StoredEmbed[]) : []);
  const inChain = new Set(rows.map((row) => row.hash));
  // Quoted posts, and posts here that a link points to, which apps show as quotes.
  const quotedOf = (embed: StoredEmbed) =>
    embed.kind === "post" ? [embed.hash] : embed.kind === "link" ? [ownPostHash(embed.url, postLinkHosts(context))].filter((hash) => hash !== null) : [];
  const quotedHashes = [...new Set(rows.flatMap((row) => embedsOf(row).flatMap(quotedOf)))].filter((hash) => !inChain.has(hash));
  if (quotedHashes.length) {
    const quoted = await db
      .prepare(`SELECT hash, fid, time, text, mentions, embeds, deleted, -1 AS depth FROM posts
        WHERE hash IN (SELECT value FROM json_each(?)) AND deleted IS NULL ORDER BY time`)
      .bind(JSON.stringify(quotedHashes))
      .all<Row>();
    rows.push(...quoted.results);
  }

  const names = await usernames(context);
  const name = (fid: number) => displayUsername(fid, names.get(fid) ?? null);
  const posts: SavedPost[] = rows.map((row) => {
    const mentions = JSON.parse(row.mentions) as { fid: number; position: number }[];
    const embeds = embedsOf(row);
    return {
      hash: row.hash,
      fid: row.fid,
      username: name(row.fid),
      time: row.time,
      text: row.deleted === null
        ? joinMentions({ text: row.text, fids: mentions.map((mention) => mention.fid), positions: mentions.map((mention) => mention.position) }, names)
        : "",
      depth: row.depth,
      pictures: embeds.flatMap((embed) => (embed.kind === "image" ? [embed.id] : [])),
      links: embeds.flatMap((embed) => (embed.kind === "link" ? [embed.url] : [])),
      gone: row.deleted !== null,
    };
  });
  const pictures = [...new Set(posts.flatMap((saved) => saved.pictures))];

  // The pictures count the copy as a use (migrations.ts), so the cleanup leaves them while it's kept.
  const written = await db.batch([
    db.prepare("INSERT INTO feedback (post, fid, time, saved, conversation) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (post) DO NOTHING")
      .bind(post.hash, post.fid, rows[0].time, context.now, JSON.stringify(posts)),
    db.prepare(`INSERT OR IGNORE INTO feedback_media (feedback, media)
        SELECT ?1, id FROM media WHERE id IN (SELECT value FROM json_each(?2)) AND EXISTS (SELECT 1 FROM feedback WHERE post = ?1)`)
      .bind(post.hash, JSON.stringify(pictures)),
    // The receipt. It has no signed message: no member made it, and apps don't check likes.
    db.prepare(`INSERT INTO likes (post, fid, time, message, post_fid) SELECT ?1, ?2, ?3, '', ?4
        WHERE EXISTS (SELECT 1 FROM posts WHERE hash = ?1 AND deleted IS NULL) ON CONFLICT DO NOTHING`)
      .bind(post.hash, FEEDBACK_FID, context.now, post.fid),
  ]);
  return written[0]!.meta.changes > 0;
}

// MARK: The admin's side

/**
 * New; fixed, when the fix is on `main` and waiting to go out, which makes the copy one a release note
 * credits; done; or won't do.
 */
export const FEEDBACK_STATUSES = ["new", "fixed", "done", "wont"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];
export const FEEDBACK_TAGS = ["bug", "idea", "other"] as const;

async function changed(result: Promise<D1Result>) {
  if ((await result).meta.changes === 0) throw problem("no-feedback");
}

/** New, fixed, done, or won't do. Each but new keeps when it was set. */
export function setFeedbackStatus(context: Context, post: string, status: FeedbackStatus) {
  return changed(context.db.prepare("UPDATE feedback SET status = ?, closed = ? WHERE post = ?")
    .bind(status, status === "new" ? null : context.now, post).run());
}

/** Bug, idea, other, or "" for none. */
export function setFeedbackTag(context: Context, post: string, tag: string) {
  if (tag !== "" && !(FEEDBACK_TAGS as readonly string[]).includes(tag)) throw problem("bad-tag");
  return changed(context.db.prepare("UPDATE feedback SET tag = ? WHERE post = ?").bind(tag === "" ? null : tag, post).run());
}

/** The admin's note, checked by the caller. "" takes it away. */
export function setFeedbackNote(context: Context, post: string, note: string) {
  return changed(context.db.prepare("UPDATE feedback SET note = ? WHERE post = ?").bind(note.trim(), post).run());
}

/**
 * Deletes the copies of `posts`, what the Feedback tab listed, at most 200, with their pictures unless a
 * post or another copy still uses them. Answers how many went.
 */
export async function deleteFeedbackList(context: Context, viewer: Viewer, posts: string[]) {
  if (posts.length === 0 || posts.length > 200 || !posts.every((post) => /^0x[0-9a-f]{40}$/.test(post))) throw problem("no-feedback");
  const [deleted] = await context.db.batch([
    context.db.prepare("DELETE FROM feedback WHERE post IN (SELECT value FROM json_each(?))").bind(JSON.stringify(posts)),
  ]);
  const count = deleted!.meta.changes;
  if (count) await logStatement(context, viewer.fid, `deleted ${count === 1 ? "1 feedback copy" : `${count} feedback copies`}`, { count }).run();
  await collect(context);
  return count;
}

/** Deletes a copy. Its pictures go with it unless a post or another copy still uses them. The post itself isn't touched. */
export async function deleteFeedback(context: Context, viewer: Viewer, post: string) {
  const row = await context.db.prepare("SELECT fid FROM feedback WHERE post = ?").bind(post).first<{ fid: number }>();
  if (!row) throw problem("no-feedback");
  await context.db.batch([
    context.db.prepare("DELETE FROM feedback WHERE post = ?").bind(post),
    logStatement(context, viewer.fid, "deleted feedback from", { fid: row.fid, post }),
  ]);
  await collect(context);
}

// MARK: The reply

/** What a reply came to: posted under the post, with its hash, or not, because the post is gone. The copy is done either way. */
export type FeedbackReply = { posted: true; hash: string } | { posted: false; gone: true };

/**
 * A reply's hash: `0x` and the first 20 bytes of SHA-256 over what it says, where, and when. It names
 * the post the way a signed one's BLAKE3 hash does; no app checks it, since nobody signed it.
 */
export async function feedbackReplyHash(parent: string, time: number, text: string) {
  return `0x${(await sha256Hex(`fatline feedback reply\n${parent}\n${time}\n${text}`)).slice(0, 40)}`;
}

/** A reply's text: plain, as long as a post can be, and not empty. */
function replyText(value: unknown) {
  const text = textField(value, "reply", TEXT.feedbackReply)?.trim();
  if (!text) throw problem("empty-reply");
  if (reversesText(text) || hasStrayMarks(text)) throw problem("hidden-text");
  return text;
}

interface ReplyTarget {
  fid: number;
  reply: string | null;
  author: number | null;
  parent: string | null;
  root: string | null;
  deleted: number | null;
}

const replyTarget = (context: Context, post: string) => context.db
  .prepare("SELECT f.fid, f.reply, p.fid AS author, p.parent, p.root, p.deleted FROM feedback f LEFT JOIN posts p ON p.hash = f.post WHERE f.post = ?")
  .bind(post).first<ReplyTarget>();

/**
 * The admin's one reply to a copy, once its fix is out: a reply under the post, from FEEDBACK_FID, with
 * `text` and nothing else, and no signed message. The copy is marked done and keeps the reply's hash, so
 * asking again is refused. When the post is gone (deleted, retention, its author left) there's nothing
 * to reply under: no reply, and the copy is still marked done. The post's author hears of it as of any
 * reply, from `feedback`. It goes with the conversation, and the admin can delete it like any post.
 */
export async function replyToFeedback(context: Context, admin: number | null, post: string, value: unknown): Promise<FeedbackReply> {
  const text = replyText(value);
  const db = context.db;
  let row = await replyTarget(context, post);
  if (!row) throw problem("no-feedback");
  if (row.reply !== null) throw problem("already-replied");
  if (row.author !== null && row.deleted === null) {
    const hash = await feedbackReplyHash(post, context.now, text);
    const root = row.parent === null ? post : (row.root ?? row.parent);
    // The reply, then the copy, then the log, each only if the one before went in, so two asks at once post one.
    const written = await db.batch([
      db.prepare(`INSERT INTO posts (hash, fid, time, parent, text, mentions, embeds, message, received, parent_fid, root)
          SELECT ?1, ${FEEDBACK_FID}, ?2, ?3, ?4, '[]', '[]', NULL, ?2, ?5, ?6
          WHERE EXISTS (SELECT 1 FROM posts WHERE hash = ?3 AND deleted IS NULL) AND EXISTS (SELECT 1 FROM feedback WHERE post = ?3 AND reply IS NULL)
          ON CONFLICT (hash) DO NOTHING`)
        .bind(hash, context.now, post, text, row.author, root),
      db.prepare(`UPDATE feedback SET reply = ?1, status = 'done', closed = ?2 WHERE post = ?3 AND reply IS NULL
          AND EXISTS (SELECT 1 FROM posts WHERE hash = ?1 AND fid = ${FEEDBACK_FID})`)
        .bind(hash, context.now, post),
      db.prepare(`INSERT INTO admin_log (time, admin, action, detail) SELECT ?1, ?2, 'replied to feedback from', ?3
          WHERE EXISTS (SELECT 1 FROM feedback WHERE post = ?4 AND reply = ?5)`)
        .bind(context.now, admin, JSON.stringify({ fid: row.fid, post, reply: hash }), post, hash),
    ]);
    if (written[0]!.meta.changes > 0) {
      notifyPost(context, {
        fid: FEEDBACK_FID, hash, parent: post, root, parentFid: row.author, text, mentioned: [], pictures: 0, picture: null,
        names: new Map([[FEEDBACK_FID, FEEDBACK_NAME]]),
      });
      return { posted: true, hash };
    }
    // Answered meanwhile, or the post went meanwhile.
    row = await replyTarget(context, post);
    if (!row) throw problem("no-feedback");
    if (row.reply !== null) throw problem("already-replied");
  }
  await db.prepare("UPDATE feedback SET status = 'done', closed = ? WHERE post = ?").bind(context.now, post).run();
  return { posted: false, gone: true };
}
