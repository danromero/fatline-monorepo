import { STORY_SECONDS } from "../protocol/text.ts";
import { deletionStatements } from "./deletion.ts";
import { storiesOn } from "./env.ts";
import type { Context, Viewer } from "./env.ts";
import { HttpError, json, notFound } from "./http.ts";
import { displayUsername } from "./identity.ts";
import { mediaLinks } from "./media.ts";
import { cachedRead, NOT_MUTED, notModified, postsJSON, selectPosts } from "./posts.ts";
import { versionTagWith } from "./store.ts";

/**
 * Stories (docs/NETWORK.md, Stories): posts with story = 1 (messages.ts), live for a day after their
 * timestamp. These routes answer 404 unless the network has STORIES=on.
 */

/** A story nobody has deleted, posted in the last day: `?2` is the oldest live time. Read by posts_live_stories. */
const LIVE = "p.story = 1 AND p.deleted IS NULL AND p.time > ?2";

/** Stories read at most this many at once: 20 a member for 50 members. */
const MOST = 1000;

function requireStories(context: Context) {
  if (!storiesOn(context.env)) throw notFound();
}

const oldestLive = (context: Context) => context.now - STORY_SECONDS;

interface MemberFace {
  fid: number;
  username: string | null;
  avatar_media: string | null;
  farcaster_media: string | null;
}

function facesStatement(context: Context, fids: number[]) {
  return context.db
    .prepare("SELECT fid, username, avatar_media, farcaster_media FROM members WHERE fid IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(fids));
}

function buildFaces(results: MemberFace[], links: Awaited<ReturnType<typeof mediaLinks>>) {
  return new Map(results.map((row) => {
    const avatar = row.avatar_media ?? row.farcaster_media;
    return [row.fid, { username: displayUsername(row.fid, row.username), avatar: avatar ? links.link(avatar, "thumb") : null }];
  }));
}

export async function faces(context: Context, fids: number[]) {
  if (fids.length === 0) return new Map<number, { username: string; avatar: string | null }>();
  const [{ results }, links] = await Promise.all([facesStatement(context, fids).all<MemberFace>(), mediaLinks(context)]);
  return buildFaces(results, links);
}

/**
 * GET /stories: live stories, minus those of people the viewer muted, grouped by person: the viewer
 * first, then everyone else by their newest story, newest first. Each person's stories run oldest
 * first. Each story is a Post with `story`, plus `seen`, whether the viewer watched it, and on the
 * viewer's own, `views`, how many others did.
 *
 * The tag carries the viewer's newest view and the oldest live story's time, so watching one or a story
 * ending changes it, as well as the stories version, which stories and their likes move, and the
 * viewer's own count, which views of their stories move (store.ts, versionTag).
 */
export async function stories(context: Context, viewer: Viewer, request: Request) {
  requireStories(context);
  const { tag } = await versionTagWith<{ views: number; viewed: number | null; oldest: number | null }>(
    context,
    viewer.fid,
    context.db
      .prepare(`SELECT COUNT(*) AS views, MAX(time) AS viewed,
        (SELECT MIN(time) FROM posts p WHERE ${LIVE}) AS oldest FROM story_views WHERE fid = ?1`)
      .bind(viewer.fid, oldestLive(context)),
    (marks) => `stories/${marks?.views ?? 0}/${marks?.viewed ?? 0}/${marks?.oldest ?? 0}`,
    { scope: "stories" },
  );
  if (request.headers.get("if-none-match") === tag) return notModified(tag);
  return cachedRead(context, tag, async () => {
    const rows = await selectPosts(context, viewer, `WHERE ${LIVE} AND ${NOT_MUTED} ORDER BY p.time, p.hash LIMIT ${MOST}`, [oldestLive(context)]);
    if (rows.length === 0) return { people: [] };
    const others = rows.filter((row) => row.fid !== viewer.fid).map((row) => row.hash);
    const own = rows.filter((row) => row.fid === viewer.fid).map((row) => row.hash);
    const authorFids = [...new Set(rows.map((row) => row.fid))];

    const [posts, batchResults, links] = await Promise.all([
      postsJSON(context, viewer, rows, { stories: true }),
      context.db.batch([
        ...(others.length
          ? [context.db.prepare("SELECT post FROM story_views WHERE post IN (SELECT value FROM json_each(?2)) AND fid = ?1").bind(viewer.fid, JSON.stringify(others))]
          : []),
        ...(own.length
          ? [context.db.prepare("SELECT post, COUNT(*) AS count FROM story_views WHERE post IN (SELECT value FROM json_each(?)) GROUP BY post").bind(JSON.stringify(own))]
          : []),
        facesStatement(context, authorFids),
      ]),
      mediaLinks(context),
    ]);

    let at = 0;
    const seenRows = others.length ? (batchResults[at++]!.results as { post: string }[]) : [];
    const viewRows = own.length ? (batchResults[at++]!.results as { post: string; count: number }[]) : [];
    const faceRows = batchResults[at]!.results as MemberFace[];
    const seen = new Set(seenRows.map((row) => row.post));
    const views = new Map(viewRows.map((row) => [row.post, row.count]));
    const named = buildFaces(faceRows, links);

    const people = new Map<number, { stories: Record<string, unknown>[]; newest: number }>();
    rows.forEach((row, index) => {
      const story = {
        ...posts[index],
        seen: row.fid === viewer.fid || seen.has(row.hash),
        ...(row.fid === viewer.fid ? { views: views.get(row.hash) ?? 0 } : {}),
      };
      const person = people.get(row.fid);
      if (person) {
        person.stories.push(story);
        person.newest = Math.max(person.newest, row.time);
      } else {
        people.set(row.fid, { stories: [story], newest: row.time });
      }
    });
    const order = [...people.entries()].sort(([a, x], [b, y]) =>
      (b === viewer.fid ? 1 : 0) - (a === viewer.fid ? 1 : 0) || y.newest - x.newest || b - a);
    return {
      people: order.flatMap(([fid, person]) => {
        const face = named.get(fid);
        return face ? [{ fid, username: face.username, avatar: face.avatar, stories: person.stories }] : [];
      }),
    };
  });
}

async function liveStory(context: Context, hash: string) {
  const row = await context.db
    .prepare(`SELECT p.fid FROM posts p WHERE p.hash = ?1 AND ${LIVE}`)
    .bind(hash, oldestLive(context))
    .first<{ fid: number }>();
  if (!row) throw notFound("That story has ended.");
  return row;
}

/** POST /stories/{hash}/seen: the viewer watched it. Watching your own records nothing. */
export async function seen(context: Context, viewer: Viewer, hash: string) {
  requireStories(context);
  const story = await liveStory(context, hash);
  if (story.fid !== viewer.fid) {
    await context.db
      .prepare("INSERT INTO story_views (post, fid, time) VALUES (?, ?, ?) ON CONFLICT (post, fid) DO NOTHING")
      .bind(hash, viewer.fid, context.now)
      .run();
  }
  return new Response(null, { status: 204 });
}

/**
 * GET /stories/{hash}/views: who watched one of your stories, newest first, and whether each liked it.
 * Only its author can ask.
 */
export async function views(context: Context, viewer: Viewer, hash: string) {
  requireStories(context);
  const story = await liveStory(context, hash);
  if (story.fid !== viewer.fid) throw new HttpError(403, "Only a story's author sees who watched it.");
  const { results } = await context.db
    .prepare(`SELECT v.fid, v.time, EXISTS (SELECT 1 FROM likes l WHERE l.post = v.post AND l.fid = v.fid) AS liked
      FROM story_views v WHERE v.post = ? ORDER BY v.time DESC, v.fid DESC LIMIT ${MOST}`)
    .bind(hash)
    .all<{ fid: number; time: number; liked: number }>();
  const named = await faces(context, results.map((row) => row.fid));
  const viewers = results.flatMap((row) => {
    const face = named.get(row.fid);
    return face ? [{ fid: row.fid, username: face.username, avatar: face.avatar, time: row.time, liked: row.liked === 1 }] : [];
  });
  return json({ viewers, count: viewers.length });
}

/**
 * Deletes stories past their day, with their likes, views, and pictures, whatever the network's
 * retention. Runs hourly; reads leave ended stories out on the minute. A network with no stories reads
 * one index entry.
 */
export async function expireStories(context: Context) {
  const any = await context.db.prepare("SELECT 1 FROM posts WHERE story = 1 AND deleted IS NULL LIMIT 1").first();
  if (!any) return;
  // Their pictures go in the hourly job's collect().
  await context.db.batch(deletionStatements(context, "story = 1 AND deleted IS NULL AND time <= ?", [oldestLive(context)]));
}

/**
 * Deletes replies to stories, and the replies under them, once their story has ended (`ends`,
 * migrations.ts), whatever the network's retention. Runs hourly, so one can outlive its story by up to an
 * hour; apps hide it at `ends`. A network with none reads one index entry.
 */
export async function expireStoryReplies(context: Context) {
  const any = await context.db.prepare("SELECT 1 FROM posts INDEXED BY posts_ending WHERE ends IS NOT NULL AND ends <= ? LIMIT 1").bind(context.now).first();
  if (!any) return;
  await context.db.batch(deletionStatements(context, "ends IS NOT NULL AND ends <= ?", [context.now]));
}
