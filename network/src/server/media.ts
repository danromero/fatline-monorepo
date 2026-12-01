import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { imageURL } from "../protocol/messages.ts";
import { MAX_LINKS, MAX_URL_BYTES } from "../protocol/text.ts";
import { networkOrigin } from "../protocol/approvals.ts";
import type { Context, Viewer } from "./env.ts";
import { base64url, badRequest, field, HttpError, json, noContent, notFound, problem, readBytes, readJSON, TEXT } from "./http.ts";
import { MAX_AVATAR_GIF_BYTES, sizeProblem, sniff, stripMetadata } from "./imagebytes.ts";
import type { ImageType } from "./imagebytes.ts";
import { checkDaily, countDaily, DAILY } from "./daily.ts";

/**
 * Images: uploads, the sizes made from them, and the signed links that serve them. The server fetches
 * nothing from elsewhere: link previews come from the author's app. See docs/NETWORK.md.
 *
 * R2 holds each image under its ID: `<id>/original`, and `<id>/display.<format>` and
 * `<id>/thumb.<format>` once a device first asks for them. D1's `media` table says whose it is.
 */

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const HOUR = 3600;
/**
 * Signed links stay the same for an hour at a time, so answers stay cacheable, and last 1 to 2 hours, so a
 * leaked link or a removed member's stops working soon. Apps key their caches on the image, not the link.
 */
export const LINK_BUCKET_SECONDS = HOUR;
const DEFAULT_LINK_HOURS = 2;
/** An image nothing ever used is deleted after a day. */
const UNUSED_UPLOAD = 24 * 3600;

export type Size = "display" | "thumb" | "original";
type MediaTier = "avif" | "webp" | "orig";
const MEDIA_SIZES: readonly Size[] = ["display", "thumb", "original"];
const MEDIA_TIERS: readonly MediaTier[] = ["avif", "webp", "orig"];

const RESIZE_TIMEOUT_MS = 5_000;
const SIZES: Record<Exclude<Size, "original">, ImageTransform> = {
  display: { width: 1280, fit: "scale-down" },
  thumb: { width: 192, height: 192, fit: "cover" },
};

export const MEDIA_ID = /^[A-Za-z0-9_-]{22}$/;

function newID() {
  return base64url(crypto.getRandomValues(new Uint8Array(16)));
}

/** Checks an image and keeps it. Throws a 400 for anything that isn't a JPEG, PNG, or GIF within the limits. */
async function store(context: Context, raw: Uint8Array, fid: number | null, kind: "upload" | "avatar", expected?: ImageType) {
  const info = sniff(raw);
  if (!info) throw badRequest("That isn't a JPEG, PNG, or GIF.");
  if (expected && info.type !== expected) throw badRequest("That image isn't the type it was sent as.");
  if (info.width < 1 || info.height < 1) throw badRequest("That image has no pixels.");
  const tooBig = sizeProblem(raw, info);
  if (tooBig) throw problem(tooBig);
  const bytes = stripMetadata(raw, info.type);
  // One that can't be read would keep whatever it hid, so it's refused.
  if (!bytes) throw badRequest("That image can't be read.");
  const id = newID();
  await bucket(context).put(`${id}/original`, bytes, { httpMetadata: { contentType: info.type } });
  await context.db
    .prepare("INSERT INTO media (id, fid, kind, type, width, height, bytes, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, fid, kind, info.type, info.width, info.height, bytes.length, context.now)
    .run();
  return { id, ...info };
}

function bucket(context: Context): R2Bucket {
  if (!context.env.MEDIA) throw new HttpError(503, "Pictures are off on this network.");
  return context.env.MEDIA;
}

/** POST /media. */
export async function upload(context: Context, viewer: Viewer, request: Request) {
  // A network with no bucket says so before reading anything.
  bucket(context);
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (type !== "image/jpeg" && type !== "image/png" && type !== "image/gif") throw badRequest("Send a JPEG, PNG, or GIF.");
  await checkDaily(context, viewer.fid, "uploads", `That's ${DAILY.uploads} pictures in a day. Try again tomorrow.`);
  const raw = await readBytes(request, MAX_UPLOAD_BYTES);
  const image = await store(context, raw, viewer.fid, "upload", type);
  await countDaily(context, viewer.fid, "uploads").run();
  return json({ id: image.id, url: imageURL(context.host, image.id), width: image.width, height: image.height });
}

// MARK: Signed links

const linksCache = new WeakMap<Context, Map<number, Promise<MediaLinks>>>();

async function buildMediaLinks(context: Context, hours: number) {
  const secret = await linkSecret(context);
  const expires = Math.floor(context.now / LINK_BUCKET_SECONDS) * LINK_BUCKET_SECONDS + hours * HOUR;
  const origin = networkOrigin(context.host);
  const keyed = hmac.create(sha256, secret);
  const made = new Map<string, string>();
  const link = (id: string, size: Size) => {
    const path = `${id}/${size}`;
    let link = made.get(path);
    if (link === undefined) {
      const signed = base64url(keyed.clone().update(new TextEncoder().encode(`${path}/${expires}`)).digest());
      link = `${origin}/media/${path}?e=${expires}&s=${signed}`;
      made.set(path, link);
    }
    return link;
  };
  return {
    link,
    /** The link without its origin, as a notification's note carries it. */
    path: (id: string, size: Size) => link(id, size).slice(origin.length),
  };
}

/**
 * Makes the links answers carry, good for `hours` from the start of this hour. Memoized per
 * request. A thread can carry thousands of links, so the key's HMAC setup is done once and copied for
 * each, about three times faster than starting over, and a link asked for again is the one already made.
 */
export function mediaLinks(context: Context, hours = DEFAULT_LINK_HOURS): Promise<MediaLinks> {
  let byHours = linksCache.get(context);
  if (!byHours) {
    byHours = new Map();
    linksCache.set(context, byHours);
  }
  let cached = byHours.get(hours);
  if (!cached) {
    cached = buildMediaLinks(context, hours).catch((error) => {
      byHours!.delete(hours);
      throw error;
    });
    byHours.set(hours, cached);
  }
  return cached;
}

export interface MediaLinks {
  link: (id: string, size: Size) => string;
  path: (id: string, size: Size) => string;
}

function signature(secret: Uint8Array, id: string, size: string, expires: number) {
  return base64url(hmac(sha256, secret, new TextEncoder().encode(`${id}/${size}/${expires}`)));
}

const dbSecrets = new Map<string, Uint8Array>();
const pendingSecrets = new Map<string, Promise<Uint8Array>>();

/**
 * The deploy's `MEDIA_SECRET`, or one the network makes for itself the first time it needs one. It
 * signs picture links here, and the challenges passkeys answer (passkeys.ts), each under its own words.
 */
export async function linkSecret(context: Context): Promise<Uint8Array> {
  const configured = context.env.MEDIA_SECRET?.trim();
  if (configured) return new TextEncoder().encode(configured);
  const cached = dbSecrets.get(context.host);
  if (cached) return cached;
  let pending = pendingSecrets.get(context.host);
  if (!pending) {
    pending = (async () => {
      const read = () => context.db.prepare("SELECT value FROM settings WHERE key = 'media_secret'").first<{ value: string }>();
      let row = await read();
      if (!row) {
        const made = base64url(crypto.getRandomValues(new Uint8Array(32)));
        await context.db.prepare("INSERT INTO settings (key, value) VALUES ('media_secret', ?) ON CONFLICT (key) DO NOTHING").bind(made).run();
        row = await read();
      }
      const encoded = new TextEncoder().encode(row!.value);
      dbSecrets.set(context.host, encoded);
      return encoded;
    })().finally(() => {
      pendingSecrets.delete(context.host);
    });
    pendingSecrets.set(context.host, pending);
  }
  return pending;
}

function acceptTier(accept: string): MediaTier {
  if (accept.includes("image/avif")) return "avif";
  if (accept.includes("image/webp")) return "webp";
  return "orig";
}

const mediaCacheKey = (context: Context, id: string, size: Size, tier: MediaTier) =>
  new Request(`${networkOrigin(context.host)}/__media/${id}/${size}/${tier}`);

/** GET /media/{id}/{size}?e=&s=. Anyone with a link that hasn't expired can load it. */
export async function serve(context: Context, request: Request, id: string, size: Size) {
  const url = new URL(request.url);
  const expires = Number(url.searchParams.get("e"));
  const given = url.searchParams.get("s") ?? "";
  const secret = await linkSecret(context);
  if (!Number.isSafeInteger(expires) || expires < context.now || !timingSafeEqual(given, signature(secret, id, size, expires))) {
    throw new HttpError(403, "That image link has expired.");
  }

  const accept = request.headers.get("accept") ?? "";
  const tier = acceptTier(accept);
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  const cacheKey = mediaCacheKey(context, id, size, tier);
  // The row first, even for a copy kept at the edge: deleting an image clears the cache only in the data
  // center that deleted it, and a picture someone deleted must stop loading everywhere at once.
  const [row, edgeKept] = await Promise.all([
    context.db.prepare("SELECT type FROM media WHERE id = ?").bind(id).first<{ type: ImageType }>(),
    cache?.match(cacheKey),
  ]);
  if (!row) throw notFound("That image isn't here.");
  if (edgeKept?.body) {
    return imageResponse(edgeKept.body, edgeKept.headers.get("content-type") ?? "image/jpeg");
  }

  const serveAndCache = (body: ReadableStream | Uint8Array, type: string, cacheable = true) => {
    const response = imageResponse(body, type);
    if (cache && cacheable) {
      const copy = response.clone();
      context.waitUntil(cache.put(cacheKey, new Response(copy.body, { headers: { "content-type": type, "cache-control": "public, max-age=86400" } })));
    }
    return response;
  };

  const images = bucket(context);

  // GIFs keep their animation, so every size is the file itself.
  if (size !== "original" && row.type !== "image/gif") {
    const format = preferredFormat(accept, row.type);
    const key = `${id}/${size}.${format.split("/")[1]}`;
    const kept = await images.get(key);
    if (kept) return serveAndCache(kept.body, format);
    if (!(await failedLately(context, key))) {
      const made = await resize(context, images, id, size, format, key);
      if (made) {
        context.waitUntil(images.put(key, made, { httpMetadata: { contentType: format } }));
        return serveAndCache(made, format);
      }
      if (context.env.IMAGES) noteFailure(context, key);
    }
  }
  const original = await images.get(`${id}/original`);
  if (!original) throw notFound("That image isn't here.");
  const failedResizeFallback = size !== "original" && row.type !== "image/gif" && Boolean(context.env.IMAGES);
  return serveAndCache(original.body, row.type, !failedResizeFallback);
}

/** How long a size the Images binding refused serves the original before it's tried again. */
const FAILED_FOR = 600;

/** Where Cloudflare's cache notes a failed resize, which nothing serves. */
const failureKey = (context: Context, key: string) => new Request(`${networkOrigin(context.host)}/__resize-failed/${key}`);

/**
 * Whether making this size failed within FAILED_FOR, in this data center. Without the note, every load
 * of a picture the binding refuses read R2 twice and waited up to RESIZE_TIMEOUT_MS, at up to PICTURES's
 * limit a minute per address.
 */
async function failedLately(context: Context, key: string) {
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  return Boolean(await cache?.match(failureKey(context, key)));
}

function noteFailure(context: Context, key: string) {
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  if (cache) context.waitUntil(cache.put(failureKey(context, key), new Response("", { headers: { "cache-control": `max-age=${FAILED_FOR}` } })));
}

/** AVIF or WebP when the device takes them. Otherwise JPEG, or PNG for a PNG, which may be transparent. */
function preferredFormat(accept: string, type: ImageType): "image/avif" | "image/webp" | "image/jpeg" | "image/png" {
  if (accept.includes("image/avif")) return "image/avif";
  if (accept.includes("image/webp")) return "image/webp";
  return type === "image/png" ? "image/png" : "image/jpeg";
}

const inFlightResizes = new Map<string, Promise<Uint8Array | null>>();

/**
 * A smaller size from the Images binding, or null when there's no binding or it refuses, as it does
 * past the free plan's monthly resizes. Then the original is served, which apps have already shrunk.
 */
async function resize(context: Context, images: R2Bucket, id: string, size: Exclude<Size, "original">, format: string, key: string) {
  if (!context.env.IMAGES) return null;
  const inflightKey = `${context.host}/${key}`;
  const existing = inFlightResizes.get(inflightKey);
  if (existing) return existing;
  const work = (async (): Promise<Uint8Array | null> => {
    const original = await images.get(`${id}/original`);
    if (!original) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A resize that stalls gives up, so the picture still loads at its original size.
      const resized = (async () => {
        const result = await context.env.IMAGES!.input(original.body)
          .transform(SIZES[size])
          .output({ format: format as ImageOutputOptions["format"], quality: 82 });
        return new Uint8Array(await new Response(result.image()).arrayBuffer());
      })();
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), RESIZE_TIMEOUT_MS);
      });
      return await Promise.race([resized, timeout]);
    } catch (error) {
      console.error("resize failed", id, size, String(error));
      return null;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  })().finally(() => {
    inFlightResizes.delete(inflightKey);
  });
  inFlightResizes.set(inflightKey, work);
  return work;
}

function imageResponse(body: ReadableStream | Uint8Array, type: string) {
  return new Response(body, {
    headers: {
      "content-type": type,
      // Each ID and size always holds the same picture.
      "cache-control": "private, max-age=86400, immutable",
      vary: "accept",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
    },
  });
}

export function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

/**
 * PUT /posts/{hash}/previews: `{ previews: [{ url, title?, description?, image? }] }`. The author's app
 * read its links' pages and sends what it found, with any picture uploaded first, so the server fetches
 * nothing. Only the post's author, only for its own links, and each replaces that link's last.
 */
export async function setPreviews(context: Context, viewer: Viewer, hash: string, request: Request) {
  const list = (await readJSON(request)).previews;
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_LINKS) throw badRequest(`previews should be a list of 1 to ${MAX_LINKS}.`);
  const post = await context.db.prepare("SELECT fid, deleted FROM posts WHERE hash = ?").bind(hash).first<{ fid: number; deleted: number | null }>();
  if (!post || post.deleted !== null) throw problem("no-post");
  if (post.fid !== viewer.fid) throw new HttpError(403, "Only a post's author can send its previews.");
  const links = new Set((await context.db.prepare("SELECT url FROM post_links WHERE post = ?").bind(hash).all<{ url: string }>()).results.map((row) => row.url));
  const statements = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) throw badRequest("Each preview should be an object.");
    const entry = item as Record<string, unknown>;
    const url = field.optionalString(entry, "url", MAX_URL_BYTES);
    if (url === undefined || !links.has(url)) throw badRequest("A preview is for one of the post's own links.");
    const image = field.optionalString(entry, "image", 100) ?? null;
    if (image !== null && !(await ownUpload(context, viewer.fid, image))) throw badRequest("That image isn't on this network.");
    statements.push(
      context.db.prepare("UPDATE post_links SET title = ?, description = ?, image = ? WHERE post = ? AND url = ?").bind(
        field.text(entry, "title", TEXT.previewTitle) ?? null, field.text(entry, "description", TEXT.previewDescription) ?? null, image, hash, url,
      ),
    );
  }
  await context.db.batch(statements);
  // A picture an earlier preview had.
  await collect(context);
  return noContent();
}

// MARK: Cleanup

/**
 * Deletes images nothing uses: at once when something used one, and a day after it came when nothing
 * ever did, such as an upload never posted. With `fid`, also
 * every image of theirs nothing uses, for someone leaving or removed. Triggers keep each image's count
 * of uses on every path (migrations.ts), so this reads only unused images, by index. 200 a call, and the
 * hourly job takes the rest.
 */
export async function collect(context: Context, fid?: number) {
  const rows = await context.db
    .prepare(`SELECT id FROM media WHERE uses = 0 AND attached = 1
      UNION SELECT id FROM media WHERE uses = 0 AND attached = 0 AND created < ?1
      UNION SELECT id FROM media WHERE fid = ?2 AND uses = 0 LIMIT 200`)
    .bind(context.now - UNUSED_UPLOAD, fid ?? null)
    .all<{ id: string }>();
  if (rows.results.length) await deleteImages(context, rows.results.map((row) => row.id));
}

/** Every key an image can have in R2: the original, and each size in each format it's served as. */
function keysOf(id: string) {
  return [`${id}/original`, ...["display", "thumb"].flatMap((size) => ["avif", "webp", "jpeg", "png"].map((format) => `${id}/${size}.${format}`))];
}

/**
 * Deletes images from R2 and D1. R2 takes up to 1,000 keys a call and doesn't mind keys that aren't
 * there, so this needs no listing. D1 gets the IDs as one JSON array, since it takes at most 100
 * values in a statement.
 */
async function deleteImages(context: Context, ids: string[]) {
  const keys = ids.flatMap(keysOf);
  if (context.env.MEDIA) for (let at = 0; at < keys.length; at += 1000) await context.env.MEDIA.delete(keys.slice(at, at + 1000));
  await context.db.prepare("DELETE FROM media WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).run();
  const cache = typeof caches === "undefined" ? undefined : caches.default;
  if (cache) {
    await Promise.all(ids.flatMap((id) =>
      MEDIA_SIZES.flatMap((size) => MEDIA_TIERS.map((tier) => cache.delete(mediaCacheKey(context, id, size, tier)))),
    ));
  }
}

/** Whether `id` is a picture `fid` uploaded to this network. */
export async function ownUpload(context: Context, fid: number, id: string) {
  return MEDIA_ID.test(id) && Boolean(await context.db.prepare("SELECT 1 FROM media WHERE id = ? AND fid = ? AND kind = 'upload'").bind(id, fid).first());
}

/**
 * Whether `id` is a picture `fid` uploaded to this network that can be a member's picture. A GIF over
 * MAX_AVATAR_GIF_BYTES throws, so the app can say why.
 */
export async function ownAvatar(context: Context, fid: number, id: string) {
  if (!MEDIA_ID.test(id)) return false;
  const row = await context.db.prepare("SELECT type, bytes FROM media WHERE id = ? AND fid = ? AND kind = 'upload'").bind(id, fid)
    .first<{ type: ImageType; bytes: number }>();
  if (row?.type === "image/gif" && row.bytes > MAX_AVATAR_GIF_BYTES) throw problem("avatar-gif-too-large");
  return Boolean(row);
}

type Preview = { title: string | null; description: string | null; image: string | null };

/**
 * Rows for the images and previews in a set of posts, for building answers. Each preview is a post's
 * own, sent by its author's app, keyed by post and link.
 */
export async function mediaFor(context: Context, ids: string[], posts: string[] = []) {
  const images = new Map<string, { width: number; height: number }>();
  const own = new Map<string, Preview>();
  const uniquePosts = [...new Set(posts)];
  const uniqueIds = [...new Set(ids)];
  const linksStmt = uniquePosts.length
    ? context.db
      .prepare(`SELECT post, url, title, description, image FROM post_links WHERE post IN (SELECT value FROM json_each(?))
        AND (title IS NOT NULL OR description IS NOT NULL OR image IS NOT NULL)`)
      .bind(JSON.stringify(uniquePosts))
    : null;
  // One JSON array, since D1 takes at most 100 values in a statement.
  const mediaStmt = uniqueIds.length
    ? context.db.prepare("SELECT id, width, height FROM media WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(uniqueIds))
    : null;

  if (linksStmt && mediaStmt) {
    const [linkRows, mediaRows] = await context.db.batch([linksStmt, mediaStmt]);
    for (const row of linkRows!.results as (Preview & { post: string; url: string })[]) own.set(`${row.post} ${row.url}`, row);
    for (const row of mediaRows!.results as { id: string; width: number; height: number }[]) images.set(row.id, row);
  } else if (linksStmt) {
    const rows = await linksStmt.all<Preview & { post: string; url: string }>();
    for (const row of rows.results) own.set(`${row.post} ${row.url}`, row);
  } else if (mediaStmt) {
    const rows = await mediaStmt.all<{ id: string; width: number; height: number }>();
    for (const row of rows.results) images.set(row.id, row);
  }
  return { images, own };
}
