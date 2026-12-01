import { blake3 } from "@noble/hashes/blake3.js";
import { toHex } from "../protocol/protobuf.ts";
import {
  byteLength, characterCount, hasStrayMarks, hidesText, joinMentions, MAX_CHARACTERS, MAX_EMBEDS, MAX_LINKS, MAX_LIVE_STORIES, MAX_MENTIONS, MAX_PICTURES,
  MAX_STORY_CHARACTERS, MAX_TEXT_BYTES, MAX_URL_BYTES, reversesText, STORY_MARK, STORY_SECONDS,
} from "../protocol/text.ts";
import { deletionStatements } from "./deletion.ts";
import { quotedBy } from "./posts.ts";
import { collect } from "./media.ts";
import { postLinkHosts, storiesOn } from "./env.ts";
import type { Context, Viewer } from "./env.ts";
import { badRequest, base64, HttpError, json, notFound, readBytes, refused } from "./http.ts";
import { notifyPost } from "./push.ts";
import { FEEDBACK_FID, saveFeedback, saysFeedback } from "./feedback.ts";
import { displayUsername } from "./identity.ts";
import { checkDaily, countDaily, dailyCountStatement, enforceDaily } from "./daily.ts";
import { allBytesOf, bytesOf, integerOf, Malformed, onlyFields, packed, readFields, safeNumber, sameBytes, utf8 } from "./wire.ts";

const MAX_MESSAGE_BYTES = 4096;
const FARCASTER_EPOCH = 1_609_459_200;
const OLDEST = 24 * 60 * 60;
const NEWEST = 10 * 60;
const LIKE = 1n;
const TOO_MANY_WRITES = "That's a lot of changes for one day. Try again tomorrow.";

const TYPE = { castAdd: 1n, castRemove: 2n, reactionAdd: 3n, reactionRemove: 4n } as const;
const BODY_FIELD = { 1: 5, 2: 6, 3: 7, 4: 7 } as const;

interface Checked {
  type: bigint;
  fid: number;
  time: number;
  hash: string;
  signer: string;
  body: Uint8Array;
  bytes: Uint8Array;
}

/** Checks a message's form, hash, and signature, as docs/NETWORK.md describes. */
async function check(bytes: Uint8Array): Promise<Checked> {
  const message = readFields(bytes);
  onlyFields(message, [1, 2, 3, 4, 5, 6, 7]);
  const data = bytesOf(message, 1);
  const dataBytes = bytesOf(message, 7);
  const signed = dataBytes ?? data;
  if (!signed || (data && dataBytes && !sameBytes(data, dataBytes))) throw new Malformed("data and data_bytes differ");

  const hash = bytesOf(message, 2);
  const signature = bytesOf(message, 4);
  const signer = bytesOf(message, 6);
  if (integerOf(message, 3) !== 1n || integerOf(message, 5) !== 1n) throw new Malformed("Unknown hash or signature scheme");
  if (hash?.length !== 20 || signature?.length !== 64 || signer?.length !== 32) throw new Malformed("Bad hash, signature, or signer");
  if (!sameBytes(blake3(signed, { dkLen: 20 }), hash)) throw new HttpError(400, "The hash doesn't match the message.");
  const key = await crypto.subtle.importKey("raw", signer.slice(), { name: "Ed25519" }, false, ["verify"]);
  if (!(await crypto.subtle.verify({ name: "Ed25519" }, key, signature.slice(), hash.slice()))) {
    throw new HttpError(400, "The signature doesn't check out.");
  }

  const fields = readFields(signed);
  // No network field: a network message must be one no Farcaster node accepts.
  const type = integerOf(fields, 1);
  if (type === undefined || !(Number(type) in BODY_FIELD)) throw new HttpError(400, "This network doesn't take that kind of message.");
  const bodyField = BODY_FIELD[Number(type) as keyof typeof BODY_FIELD];
  onlyFields(fields, [1, 2, 3, bodyField]);
  const timestamp = integerOf(fields, 3);
  if (timestamp === undefined || timestamp > 0xffffffffn) throw new Malformed("Bad timestamp");
  return {
    type,
    fid: safeNumber(integerOf(fields, 2), "FID"),
    time: Number(timestamp) + FARCASTER_EPOCH,
    hash: toHex(hash),
    signer: toHex(signer),
    body: bytesOf(fields, bodyField) ?? new Uint8Array(),
    bytes,
  };
}

interface CastRef {
  fid: number;
  hash: string;
}

function castId(bytes: Uint8Array): CastRef {
  const fields = readFields(bytes);
  onlyFields(fields, [1, 2]);
  const hash = bytesOf(fields, 2);
  if (hash?.length !== 20) throw new Malformed("A post's hash is 20 bytes");
  // FEEDBACK_FID's replies can be liked, answered and quoted. Its FID is 0, which encoders like
  // Farcaster's leave out, so a missing FID names it too. It still has to match the post's.
  const fid = integerOf(fields, 1);
  return { fid: fid === undefined || fid === 0n ? FEEDBACK_FID : safeNumber(fid, "FID"), hash: toHex(hash) };
}

/**
 * The message's key is still live and its sender still a member, checked in the statement that writes
 * it, with the sender's FID as `?2` and the key as `?10`. A post or like checked before the admin
 * removed someone, and written after, would otherwise stay with no member to delete it.
 */
const STILL_SIGNING = "EXISTS (SELECT 1 FROM network_keys WHERE key = ?10 AND fid = ?2 AND revoked IS NULL) AND EXISTS (SELECT 1 FROM members WHERE fid = ?2)";

export type StoredEmbed = { kind: "link"; url: string } | { kind: "image"; id: string; url: string } | { kind: "post"; fid: number; hash: string };

/** POST /messages. */
export async function submit(context: Context, viewer: Viewer, request: Request) {
  const bytes = await readBytes(request, MAX_MESSAGE_BYTES);
  let message: Checked;
  try {
    message = await check(bytes);
  } catch (error) {
    if (error instanceof Malformed) throw badRequest(`That message isn't one this network takes: ${error.message}.`);
    throw error;
  }
  if (message.fid !== viewer.fid) throw new HttpError(403, "You can only send messages for your own account.");
  // The session check already proved viewer.networkKey is live for viewer.fid; only check another key of theirs.
  if (message.signer !== viewer.networkKey) {
    const signer = await context.db
      .prepare("SELECT 1 FROM network_keys WHERE key = ? AND fid = ? AND revoked IS NULL")
      .bind(message.signer, message.fid)
      .first();
    if (!signer) throw new HttpError(400, "That message wasn't signed by one of your keys on this network.");
  }
  if (message.time < context.now - OLDEST || message.time > context.now + NEWEST) {
    throw badRequest("That message's time is too far from now. Check your device's clock.");
  }
  // Deleting never counts against the day's changes, so someone can always take down what a stolen device posted.
  const counted = message.type !== TYPE.castRemove;

  let changed: boolean;
  try {
    // The server never reads a link's page: the author's app sends previews (PUT /posts/{hash}/previews).
    // Older apps also send `fatline-previews: app`, which changes nothing now.
    if (message.type === TYPE.castAdd) changed = await addPost(context, message);
    else if (message.type === TYPE.castRemove) changed = await removePost(context, message);
    else changed = await react(context, message, message.type === TYPE.reactionAdd);
  } catch (error) {
    if (error instanceof Malformed) throw badRequest(`That message isn't one this network takes: ${error.message}.`);
    throw error;
  }
  // A delete that deleted nothing, a message sent again, counts after all, so replaying one can't write without end.
  if (!counted && !changed) await checkDaily(context, message.fid, "writes", TOO_MANY_WRITES);
  if (counted || !changed) await countDaily(context, message.fid, "writes", context.usage?.written ?? 1).run();
  return json({ hash: message.hash });
}

/** Each handler answers whether it changed anything, so a message sent again costs no version bump. */
async function addPost(context: Context, message: Checked): Promise<boolean> {
  const fields = readFields(message.body);
  // parent_url (7) marks a story, on a network that takes them. Anywhere else it's a field this network doesn't take.
  onlyFields(fields, storiesOn(context.env) ? [2, 3, 4, 5, 6, 7] : [2, 3, 4, 5, 6]);
  if (bytesOf(fields, 7) !== undefined) return addStory(context, message, fields);
  const textBytes = bytesOf(fields, 4) ?? new Uint8Array();
  const text = utf8(textBytes);
  const mentioned = packed(bytesOf(fields, 2) ?? new Uint8Array()).map((value) => safeNumber(value, "mention"));
  const positions = packed(bytesOf(fields, 5) ?? new Uint8Array()).map(Number);
  const parentBytes = bytesOf(fields, 3);
  const parent = parentBytes ? castId(parentBytes) : null;
  const embedFields = allBytesOf(fields, 6);

  let formatError: unknown;
  try {
    if (textBytes.length > MAX_TEXT_BYTES) throw badRequest("That post's text is too long.");
    if (reversesText(text) || hasStrayMarks(text)) throw badRequest("A post can't have characters that reverse or hide text.");
    if (mentioned.length > MAX_MENTIONS) throw badRequest("A post can mention at most 10 people.");
    if (mentioned.length !== positions.length) throw new Malformed("Mentions and positions don't match");
    if (positions.some((position, index) => position > textBytes.length || (index > 0 && position < positions[index - 1]!))) {
      throw new Malformed("Bad mention position");
    }
    if (embedFields.length > MAX_EMBEDS) throw badRequest("A post can have at most 10 pictures and 2 links.");
    if (text.trim() === "" && mentioned.length === 0 && embedFields.length === 0) throw badRequest("That post is empty.");
  } catch (error) {
    formatError = error;
  }

  let embedError: unknown;
  let embeds: StoredEmbed[] = [];
  let uniqueImageIds: string[] = [];
  let quotedHashes: string[] = [];
  let allPostHashes: string[] = [];
  if (!formatError && embedFields.length > 0) {
    try {
      embeds = parseEmbeds(context, embedFields);
      uniqueImageIds = [...new Set(embeds.flatMap((item) => (item.kind === "image" ? [item.id] : [])))];
      const hosts = postLinkHosts(context);
      quotedHashes = [...new Set(embeds.flatMap((embed) => {
        const hash = quotedBy(embed, hosts);
        return hash ? [hash] : [];
      }))];
      allPostHashes = [...new Set([
        ...embeds.flatMap((item) => (item.kind === "post" ? [item.hash] : [])),
        ...quotedHashes,
      ])];
    } catch (error) {
      embedError = error;
    }
  }

  const checks: D1PreparedStatement[] = [
    dailyCountStatement(context, message.fid, "writes"),
    // A deleted post's hash is kept in removed, even while a placeholder with its hash stays for its replies.
    context.db.prepare("SELECT 1 FROM removed WHERE hash = ?").bind(message.hash),
    context.db.prepare("SELECT 1 FROM posts WHERE hash = ?").bind(message.hash),
  ];
  let membersIndex = -1;
  let mediaIndex = -1;
  let quotedIndex = -1;
  let parentIndex = -1;
  if (!formatError) {
    membersIndex = checks.length;
    if (mentioned.length === 0) {
      checks.push(context.db.prepare("SELECT fid, username FROM members WHERE fid = ?").bind(message.fid));
    } else {
      checks.push(context.db.prepare("SELECT fid, username FROM members WHERE fid IN (SELECT value FROM json_each(?1))")
        .bind(JSON.stringify([...new Set([message.fid, ...mentioned])])));
    }
    if (!embedError) {
      if (uniqueImageIds.length > 0) {
        mediaIndex = checks.length;
        checks.push(context.db.prepare("SELECT COUNT(*) AS count FROM media WHERE fid = ?1 AND kind = 'upload' AND id IN (SELECT value FROM json_each(?2))")
          .bind(message.fid, JSON.stringify(uniqueImageIds)));
      }
      if (allPostHashes.length > 0) {
        quotedIndex = checks.length;
        checks.push(context.db.prepare("SELECT hash, fid, deleted, story, time FROM posts WHERE hash IN (SELECT value FROM json_each(?1))")
          .bind(JSON.stringify(allPostHashes)));
      }
      if (parent) {
        parentIndex = checks.length;
        checks.push(context.db.prepare("SELECT fid, parent, root, deleted, story, ends FROM posts WHERE hash = ?").bind(parent.hash));
      }
    }
  }

  const checked = await context.db.batch(checks);
  enforceDaily((checked[0]!.results as { count: number }[])[0]?.count, "writes", TOO_MANY_WRITES);
  if (checked[1]!.results.length > 0) throw badRequest("That post was deleted.");
  if (checked[2]!.results.length > 0) return false;
  if (formatError) throw formatError;

  const names = new Map(
    (checked[membersIndex]!.results as { fid: number; username: string | null }[]).map((row) => [row.fid, displayUsername(row.fid, row.username)]),
  );
  for (const fid of mentioned) if (!names.has(fid)) throw badRequest("You can only mention members of this network.");
  const shown = joinMentions({ text, fids: mentioned, positions }, names);
  if (characterCount(shown) > MAX_CHARACTERS) throw badRequest("That post is over 280 characters.");
  if (embedError) throw embedError;

  if (mediaIndex !== -1) {
    const found = (checked[mediaIndex]!.results as { count: number }[])[0]?.count ?? 0;
    if (found !== uniqueImageIds.length) throw badRequest("That image isn't on this network.");
  }
  const quotedRows = new Map(
    quotedIndex === -1
      ? []
      : (checked[quotedIndex]!.results as { hash: string; fid: number; deleted: number | null; story: number; time: number }[]).map((row) => [row.hash, row]),
  );
  for (const item of embeds) {
    if (item.kind !== "post") continue;
    const row = quotedRows.get(item.hash);
    if (!row || row.deleted !== null || row.fid !== item.fid) throw badRequest("The post you're quoting isn't here.");
  }

  // A reply answers a post or another reply. Its root is the post the conversation started from.
  let root: string | null = null;
  // When it goes, for a reply to a story and every reply under it (migrations.ts, posts_ending).
  let ends: number | null = null;
  if (parent) {
    const row = (checked[parentIndex]!.results as { fid: number; parent: string | null; root: string | null; deleted: number | null; story: number; ends: number | null }[])[0];
    if (!row || row.fid !== parent.fid || row.deleted !== null) throw badRequest("The post you're replying to isn't here.");
    if (row.story) throw badRequest("Stories take likes, not replies.");
    if (row.ends !== null && row.ends <= context.now) throw badRequest("That conversation has ended with its story.");
    root = row.parent === null ? parent.hash : (row.root ?? row.parent);
    ends = row.ends;
  }

  // A story it quotes makes it a reply to that story (docs/NETWORK.md, Stories): a post of its own, with
  // the story kept beside it rather than in its embeds, so nothing of the story outlives its day but its
  // hash and author. The signed message still names the story, so apps can check the mark.
  let storyReply: { hash: string; fid: number } | null = null;
  const storyEmbeds = embeds.filter((item): item is Extract<StoredEmbed, { kind: "post" }> =>
    item.kind === "post" && quotedRows.get(item.hash)?.story === 1);
  if (storyEmbeds.length > 0) {
    if (storyEmbeds.length > 1) throw badRequest("A post can reply to one story.");
    if (parent) throw badRequest("A reply to a story can't answer a post too.");
    const story = storyEmbeds[0]!;
    if (quotedRows.get(story.hash)!.time <= context.now - STORY_SECONDS) throw badRequest("That story has ended.");
    if (story.fid === message.fid) throw badRequest("You can't reply to your own story.");
    embeds = embeds.filter((item) => item !== story);
    if (text.trim() === "" && mentioned.length === 0 && embeds.length === 0) throw badRequest("That reply is empty.");
    storyReply = { hash: story.hash, fid: story.fid };
    ends = quotedRows.get(story.hash)!.time + STORY_SECONDS;
    const hosts = postLinkHosts(context);
    quotedHashes = [...new Set(embeds.flatMap((embed) => {
      const hash = quotedBy(embed, hosts);
      return hash ? [hash] : [];
    }))];
  }

  const mentionRows = [...new Set(mentioned)].filter((fid) => fid !== message.fid);
  // A quote would keep a story past its day.
  if (quotedHashes.some((hash) => quotedRows.get(hash)?.story === 1)) {
    throw badRequest("You can't quote a story.");
  }
  // Everything after the post goes in only if the post did, so nothing is left pointing at a post that isn't there.
  const posted = "EXISTS (SELECT 1 FROM posts WHERE hash = ?1)";
  const written = await context.db.batch([
    context.db
      .prepare(`INSERT INTO posts (hash, fid, time, parent, text, mentions, embeds, message, received, parent_fid, root, active, story_reply, story_reply_fid, ends)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?11, ?12, ?13, ?14, ?15, ?16 WHERE ${STILL_SIGNING} ON CONFLICT (hash) DO NOTHING`)
      .bind(
        message.hash, message.fid, message.time, parent?.hash ?? null, text,
        JSON.stringify(mentioned.map((fid, index) => ({ fid, position: positions[index] }))),
        JSON.stringify(embeds), base64(message.bytes), context.now, message.signer, parent?.fid ?? null, root,
        parent ? null : message.time, storyReply?.hash ?? null, storyReply?.fid ?? null, ends,
      ),
    ...mentionRows.map((fid) =>
      context.db.prepare(`INSERT INTO mentions (post, fid, author, time) SELECT ?1, ?2, ?3, ?4 WHERE ${posted} ON CONFLICT DO NOTHING`)
        .bind(message.hash, fid, message.fid, message.time),
    ),
    // Not quoting yourself, nor a post that isn't here (a link can name anything).
    ...quotedHashes.map((hash) =>
      context.db.prepare(`INSERT INTO quotes (post, quoted, quoted_fid, author, time)
          SELECT ?1, q.hash, q.fid, ?3, ?4 FROM posts q WHERE q.hash = ?2 AND q.deleted IS NULL AND q.fid != ?3 AND ${posted}
          ON CONFLICT DO NOTHING`)
        .bind(message.hash, hash, message.fid, message.time),
    ),
    // The key's approval, kept past the account's newest network keys, so apps can check this post (GET /keys/{key}).
    context.db
      .prepare(`INSERT INTO key_approvals (key, fid, device_key, issued, signature)
        SELECT key, fid, device_key, issued, signature FROM network_keys WHERE key = ?2 AND ${posted} ON CONFLICT (key) DO NOTHING`)
      .bind(message.hash, message.signer),
  ]);
  // Removed, or signed out everywhere, while this was being checked: nothing went in.
  if (written[0]!.meta.changes === 0 && !(await context.db.prepare("SELECT 1 FROM posts WHERE hash = ?").bind(message.hash).first())) throw refused();
  const added = written[0]!.meta.changes > 0;
  if (added) {
    const pictures = embeds.flatMap((item) => (item.kind === "image" ? [item.id] : []));
    notifyPost(context, {
      fid: message.fid, hash: message.hash, parent: parent?.hash ?? null, root, parentFid: parent?.fid ?? null, storyFid: storyReply?.fid ?? null,
      text: shown, mentioned: mentionRows,
      pictures: pictures.length, picture: pictures[0] ?? null, names,
    });
    // The post is in whatever happens here, so a copy that fails doesn't fail the post.
    if (saysFeedback(text)) {
      try {
        await saveFeedback(context, { hash: message.hash, fid: message.fid });
      } catch (error) {
        console.error("feedback_failed", error instanceof Error ? error.message : "unknown");
      }
    }
  }
  return added;
}

/**
 * A story (docs/NETWORK.md, Stories): one line of text, one of the network's own images, or both, with
 * STORY_MARK as its parent_url. It goes in posts with story = 1, so likes, deleting, pictures, mutes, and
 * removal work as they do for posts, and feeds, threads, and summaries leave it out. No notification.
 */
async function addStory(context: Context, message: Checked, fields: ReturnType<typeof readFields>): Promise<boolean> {
  let formatError: unknown;
  let text = "";
  let embedFields: Uint8Array[] = [];
  try {
    if (utf8(bytesOf(fields, 7)!) !== STORY_MARK) throw badRequest("This network only takes a parent_url that marks a story.");
    if (bytesOf(fields, 3) !== undefined) throw badRequest("A story can't be a reply.");
    // Encoders like Farcaster's send the packed mention fields even when empty.
    if ((bytesOf(fields, 2)?.length ?? 0) > 0 || (bytesOf(fields, 5)?.length ?? 0) > 0) throw badRequest("A story can't mention anyone.");
    const textBytes = bytesOf(fields, 4) ?? new Uint8Array();
    text = utf8(textBytes);
    embedFields = allBytesOf(fields, 6);
    if (textBytes.length > MAX_TEXT_BYTES) throw badRequest("That story's text is too long.");
    if (reversesText(text) || hasStrayMarks(text)) throw badRequest("A story can't have characters that reverse or hide text.");
    if (/[\r\n\u2028\u2029]/.test(text)) throw badRequest("A story is one line.");
    if (characterCount(text) > MAX_STORY_CHARACTERS) throw badRequest("A story is at most 140 characters.");
    if (embedFields.length > 1) throw badRequest("A story can have one picture.");
    if (text.trim() === "" && embedFields.length === 0) throw badRequest("That story is empty.");
  } catch (error) {
    formatError = error;
  }

  let embedError: unknown;
  let embeds: StoredEmbed[] = [];
  let uniqueImageIds: string[] = [];
  if (!formatError && embedFields.length > 0) {
    try {
      embeds = parseEmbeds(context, embedFields);
      uniqueImageIds = [...new Set(embeds.flatMap((item) => (item.kind === "image" ? [item.id] : [])))];
    } catch (error) {
      embedError = error;
    }
  }

  const checks: D1PreparedStatement[] = [
    dailyCountStatement(context, message.fid, "writes"),
    context.db.prepare("SELECT 1 FROM removed WHERE hash = ?").bind(message.hash),
    context.db.prepare("SELECT 1 FROM posts WHERE hash = ?").bind(message.hash),
  ];
  let mediaIndex = -1;
  let liveIndex = -1;
  if (!formatError && !embedError) {
    if (uniqueImageIds.length > 0) {
      mediaIndex = checks.length;
      checks.push(context.db.prepare("SELECT COUNT(*) AS count FROM media WHERE fid = ?1 AND kind = 'upload' AND id IN (SELECT value FROM json_each(?2))")
        .bind(message.fid, JSON.stringify(uniqueImageIds)));
    }
    liveIndex = checks.length;
    checks.push(context.db.prepare("SELECT COUNT(*) AS count FROM posts INDEXED BY posts_live_stories_by_fid WHERE fid = ? AND story = 1 AND deleted IS NULL AND time > ?")
      .bind(message.fid, context.now - STORY_SECONDS));
  }

  const checked = await context.db.batch(checks);
  enforceDaily((checked[0]!.results as { count: number }[])[0]?.count, "writes", TOO_MANY_WRITES);
  if (checked[1]!.results.length > 0) throw badRequest("That story was deleted.");
  if (checked[2]!.results.length > 0) return false;
  if (formatError) throw formatError;
  if (embedError) throw embedError;

  if (mediaIndex !== -1) {
    const found = (checked[mediaIndex]!.results as { count: number }[])[0]?.count ?? 0;
    if (found !== uniqueImageIds.length) throw badRequest("That image isn't on this network.");
  }
  if (embeds.some((embed) => embed.kind !== "image")) throw badRequest("A story can't have links or quoted posts.");
  if (((checked[liveIndex]!.results as { count: number }[])[0]?.count ?? 0) >= MAX_LIVE_STORIES) {
    throw badRequest("You have 20 stories up. Try again once one ends.");
  }

  const posted = "EXISTS (SELECT 1 FROM posts WHERE hash = ?1)";
  const written = await context.db.batch([
    context.db
      .prepare(`INSERT INTO posts (hash, fid, time, parent, text, mentions, embeds, message, received, parent_fid, root, story, active)
        SELECT ?1, ?2, ?3, NULL, ?4, '[]', ?5, ?6, ?7, NULL, NULL, 1, ?3 WHERE ${STILL_SIGNING} ON CONFLICT (hash) DO NOTHING`)
      .bind(message.hash, message.fid, message.time, text, JSON.stringify(embeds), base64(message.bytes), context.now, null, null, message.signer),
    context.db
      .prepare(`INSERT INTO key_approvals (key, fid, device_key, issued, signature)
        SELECT key, fid, device_key, issued, signature FROM network_keys WHERE key = ?2 AND ${posted} ON CONFLICT (key) DO NOTHING`)
      .bind(message.hash, message.signer),
  ]);
  if (written[0]!.meta.changes === 0 && !(await context.db.prepare("SELECT 1 FROM posts WHERE hash = ?").bind(message.hash).first())) throw refused();
  return written[0]!.meta.changes > 0;
}

/**
 * Parses a post's embeds and enforces the picture and link/quote limits before any database reads.
 */
function parseEmbeds(context: Context, fields: Uint8Array[]): StoredEmbed[] {
  const embeds = fields.map((bytes) => readEmbed(context, bytes));
  const ids = embeds.flatMap((item) => (item.kind === "image" ? [item.id] : []));
  if (ids.length > MAX_PICTURES) throw badRequest("A post can have at most 10 pictures.");
  if (embeds.length - ids.length > MAX_LINKS) throw badRequest("A post can have at most 2 links or quoted posts.");
  return embeds;
}

/** One embed as sent, before the database checks the image or quoted post it names. */
function readEmbed(context: Context, bytes: Uint8Array): StoredEmbed {
  const fields = readFields(bytes);
  onlyFields(fields, [1, 2]);
  const urlBytes = bytesOf(fields, 1);
  const cast = bytesOf(fields, 2);
  if ((urlBytes === undefined) === (cast === undefined)) throw new Malformed("An embed is a link or a post");
  if (cast) return { kind: "post", ...castId(cast) };

  const url = utf8(urlBytes!);
  if (byteLength(url) > MAX_URL_BYTES) throw badRequest("That link is too long.");
  // Links are shown as sent, so they follow the rules names do.
  if (hidesText(url)) throw badRequest("That link has characters that hide or reverse text.");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw badRequest("That isn't a link.");
  }
  if (parsed.protocol !== "https:") throw badRequest("Links must use https.");
  const image = /^\/m\/([A-Za-z0-9_-]{1,64})$/.exec(parsed.pathname);
  if (parsed.host.toLowerCase() === context.host && image) return { kind: "image", id: image[1]!, url };
  return { kind: "link", url };
}

async function removePost(context: Context, message: Checked): Promise<boolean> {
  const fields = readFields(message.body);
  onlyFields(fields, [1]);
  const target = bytesOf(fields, 1);
  if (target?.length !== 20) throw new Malformed("A post's hash is 20 bytes");
  const hash = toHex(target);
  const [postRes, removedRes] = await context.db.batch([
    context.db.prepare("SELECT fid, deleted, embeds FROM posts WHERE hash = ?").bind(hash),
    context.db.prepare("SELECT fid FROM removed WHERE hash = ?").bind(hash),
  ]);
  const row = (postRes!.results as { fid: number; deleted: number | null; embeds: string }[])[0];
  if (!row) {
    const removed = (removedRes!.results as { fid: number }[])[0];
    if (removed?.fid === message.fid) return false;
    throw notFound("That post isn't here.");
  }
  if (row.fid !== message.fid) throw new HttpError(403, "You can only delete your own posts.");
  if (row.deleted !== null) return false;
  await context.db.batch(deletionStatements(context, "hash = ?", [hash]));
  if (row.embeds !== "[]") await collect(context);
  return true;
}

async function react(context: Context, message: Checked, add: boolean): Promise<boolean> {
  const fields = readFields(message.body);
  onlyFields(fields, [1, 2]);
  if (integerOf(fields, 1) !== LIKE) throw badRequest("This network only takes likes.");
  const targetBytes = bytesOf(fields, 2);
  if (!targetBytes) throw new Malformed("A like names a post");
  const target = castId(targetBytes);
  if (!add) {
    await checkDaily(context, message.fid, "writes", TOO_MANY_WRITES);
    const removed = await context.db.prepare("DELETE FROM likes WHERE post = ? AND fid = ?").bind(target.hash, message.fid).run();
    return removed.meta.changes > 0;
  }
  const [dailyRes, postRes] = await context.db.batch([
    dailyCountStatement(context, message.fid, "writes"),
    context.db.prepare("SELECT fid, time, story FROM posts WHERE hash = ? AND deleted IS NULL").bind(target.hash),
  ]);
  enforceDaily((dailyRes!.results as { count: number }[])[0]?.count, "writes", TOO_MANY_WRITES);
  const row = (postRes!.results as { fid: number; time: number; story: number }[])[0];
  if (!row || row.fid !== target.fid) throw badRequest("The post you're liking isn't here.");
  if (row.story && row.time <= context.now - STORY_SECONDS) throw badRequest("That story has ended.");
  return (await context.db
    .prepare(`INSERT INTO likes (post, fid, time, message, post_fid) SELECT ?1, ?2, ?3, ?4, ?6 WHERE ${STILL_SIGNING.replaceAll("?10", "?5")}
      ON CONFLICT (post, fid) DO NOTHING`)
    .bind(target.hash, message.fid, message.time, base64(message.bytes), message.signer, row.fid)
    .run()).meta.changes > 0;
}
