import type { Context, Viewer } from "./env.ts";
import { badRequest, base64url, fromBase64url, json, notFound } from "./http.ts";
import { FEEDBACK_FID, FEEDBACK_NAME } from "./identity.ts";
import { selectPosts } from "./posts.ts";
import { faces } from "./stories.ts";

/** How many likers a page names. */
const PAGE = 100;

/** A page's cursor: the last liker's like time and FID, as `time:fid` in base64url. */
function readCursor(text: string | null): { time: number; fid: number } | null {
  if (!text) return null;
  const decoded = fromBase64url(text);
  const match = decoded && /^(\d{1,12}):(\d{1,16})$/.exec(new TextDecoder().decode(decoded));
  if (!match) throw badRequest("That cursor isn't valid.");
  return { time: Number(match[1]), fid: Number(match[2]) };
}

const cursorFor = (row: { time: number; fid: number }) => base64url(new TextEncoder().encode(`${row.time}:${row.fid}`));

/**
 * GET /posts/{hash}/likes: everyone who liked a post, newest first, a page at a time (`limit`, up to 100),
 * without anyone the viewer muted. Any member may ask about any post they can read, since its count
 * already shows ([owner], November 29, 2026). A story's likers stay its author's, in its views. Not cached: it's read when a
 * member opens the list, and a cached copy would have to clear on every like and unlike.
 */
export async function likers(context: Context, viewer: Viewer, hash: string, request: Request) {
  const parameters = new URL(request.url).searchParams;
  const cursor = readCursor(parameters.get("cursor"));
  // An opened post's "Liked by helen, mika, and 4 others" asks for 3.
  const asked = parameters.get("limit");
  if (asked !== null && !/^(?:[1-9]|[1-9]\d|100)$/.test(asked)) throw badRequest("A limit is 1 to 100.");
  const size = asked === null ? PAGE : Number(asked);
  const [post] = await selectPosts(context, viewer, "WHERE p.hash = ?2", [hash]);
  if (!post || post.story || post.deleted !== null) throw notFound("That post isn't here.");
  // Newest first straight off the index, so D1 sorts nothing and reads one page.
  const { results } = await context.db
    .prepare(`SELECT l.fid, l.time FROM likes l INDEXED BY likes_by_post_and_time
      WHERE l.post = ?2 AND l.fid NOT IN (SELECT muted FROM mutes WHERE fid = ?1)
      ${cursor ? "AND (l.time < ?3 OR (l.time = ?3 AND l.fid < ?4))" : ""}
      ORDER BY l.time DESC, l.fid DESC LIMIT ${size + 1}`)
    .bind(viewer.fid, hash, ...(cursor ? [cursor.time, cursor.fid] : []))
    .all<{ fid: number; time: number }>();
  const page = results.slice(0, size);
  const named = await faces(context, page.map((row) => row.fid));
  // Someone who left has no member row, and no name to show. Feedback, which likes every post saved as
  // feedback, has none either, and is named as Activity names it.
  const people = page.flatMap((row) => {
    if (row.fid === FEEDBACK_FID) return [{ fid: row.fid, username: FEEDBACK_NAME, avatar: null, time: row.time }];
    const face = named.get(row.fid);
    return face ? [{ fid: row.fid, username: face.username, avatar: face.avatar, time: row.time }] : [];
  });
  return json({ likers: people, next: results.length > size ? cursorFor(page.at(-1)!) : null });
}
