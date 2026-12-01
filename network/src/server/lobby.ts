import { characterCount, hasStrayMarks, MAX_CHARACTERS, reversesText } from "../protocol/text.ts";
import { features, lobbyOn } from "./env.ts";
import type { Context, Viewer } from "./env.ts";
import { badRequest, HttpError, json, notFound, readJSON } from "./http.ts";
import { faces } from "./stories.ts";

/**
 * The Lobby (docs/NETWORK.md, Lobby): one standing chat room per network, text only, where each line
 * goes six hours after it's sent (an hour until December 1, 2026). Experimental, behind Labs in the iPhone app (the owner, November 30,
 * 2026: "lobby is a labs feature for now"). These routes answer 404 unless the network has LOBBY=on.
 *
 * Lines aren't signed messages, as posts are: the network could make one up. That's the price of an
 * experiment; signing them is for when it stays.
 */

/** How long a line lasts. Reads leave older ones out at once; the hourly job deletes them. */
export const LOBBY_SECONDS = 6 * 60 * 60;
/**
 * What an app that doesn't say `lobby-6h` in Fatline-Features gets: lines from the last hour, each ending
 * an hour after it's sent. iPhone builds 43 and 44 drop any line whose end isn't exactly an hour on.
 */
const OLD_LOBBY_SECONDS = 60 * 60;
/** Who has the room open's marks go once nobody has renewed them in this long. */
const HERE_KEPT = 60 * 60;
/** Who has the room open: a member whose app asked with `here=1` in the last minute. */
const HERE_SECONDS = 60;
/** Presence is written at most this often a member, so a room polled every few seconds writes little. */
const HERE_EVERY = 20;
/** Lines one read sends at most: the newest, when there are more. */
const MOST = 200;
/** How long a live socket lasts before the app must sign in for another (lobby-hub.ts, `until`). */
const LIVE_SECONDS = 15 * 60;

function requireLobby(context: Context) {
  if (!lobbyOn(context.env)) throw notFound();
}

/** How long lines last for the app asking: six hours, or an hour for builds from before (OLD_LOBBY_SECONDS). */
function lasts(request: Request) {
  return features(request).has("lobby-6h") ? LOBBY_SECONDS : OLD_LOBBY_SECONDS;
}

interface LineRow {
  id: number;
  fid: number;
  time: number;
  text: string;
}

/**
 * GET /lobby?after=&here=1: the last six hours' lines after `after` (a line's id, 0 or none for all),
 * oldest first, without people the viewer muted, and who's here. `here=1` says the viewer has the room
 * open, so they count among them; Home's bar asks without it. An app from before `lobby-6h` gets the last
 * hour's (`lasts`). Not cached: it's read every few seconds while the room is open.
 */
export async function lobby(context: Context, viewer: Viewer, request: Request) {
  requireLobby(context);
  const parameters = new URL(request.url).searchParams;
  const afterText = parameters.get("after") ?? "0";
  if (!/^\d{1,16}$/.test(afterText)) throw badRequest("after should be a line's id.");
  const after = Number(afterText);
  const seconds = lasts(request);
  const db = context.db;
  const statements = [
    // Newest first, so a busy hour sends its newest MOST; turned around below.
    db.prepare(`SELECT id, fid, time, text FROM lobby WHERE id > ?1 AND time > ?2
      AND fid NOT IN (SELECT muted FROM mutes WHERE fid = ?3) ORDER BY id DESC LIMIT ${MOST}`)
      .bind(after, context.now - seconds, viewer.fid),
    db.prepare(`SELECT fid FROM lobby_here INDEXED BY lobby_here_by_seen WHERE seen > ?1
      AND fid NOT IN (SELECT muted FROM mutes WHERE fid = ?2) ORDER BY seen DESC LIMIT 50`)
      .bind(context.now - HERE_SECONDS, viewer.fid),
  ];
  if (parameters.get("here") === "1") {
    // Writes only when the last mark is older than HERE_EVERY.
    statements.push(
      db.prepare(`INSERT INTO lobby_here (fid, seen) VALUES (?1, ?2)
        ON CONFLICT (fid) DO UPDATE SET seen = excluded.seen WHERE lobby_here.seen < excluded.seen - ${HERE_EVERY}`)
        .bind(viewer.fid, context.now),
    );
  }
  const [linesResult, hereResult] = await db.batch(statements);
  const lines = (linesResult!.results as LineRow[]).reverse();
  const hereFids = (hereResult!.results as { fid: number }[]).map((row) => row.fid);
  if (parameters.get("here") === "1" && !hereFids.includes(viewer.fid)) hereFids.unshift(viewer.fid);
  const named = await faces(context, [...new Set([...lines.map((line) => line.fid), ...hereFids])]);
  const response = json({
    lines: lines.flatMap((line) => {
      const face = named.get(line.fid);
      return face ? [{ id: line.id, fid: line.fid, username: face.username, avatar: face.avatar, time: line.time, text: line.text, ends: line.time + seconds }] : [];
    }),
    here: hereFids.flatMap((fid) => {
      const face = named.get(fid);
      return face ? [{ fid, username: face.username, avatar: face.avatar }] : [];
    }),
  });
  response.headers.set("cache-control", "no-store");
  return response;
}

/**
 * POST /lobby: `{ "text" }`, one line of up to 280 characters, kept for six hours. Line breaks become
 * spaces. Answers the line as GET /lobby sends it, to the same app.
 */
export async function say(context: Context, viewer: Viewer, request: Request) {
  requireLobby(context);
  const body = await readJSON(request, 4 * 1024);
  if (typeof body.text !== "string") throw badRequest("text should be the line.");
  const text = body.text.replace(/[\r\n\u2028\u2029]+/g, " ").replace(/\p{Cc}/gu, "").trim();
  if (!text) throw badRequest("Say something first.");
  if (characterCount(text) > MAX_CHARACTERS) throw badRequest("That line is over 280 characters.");
  if (reversesText(text) || hasStrayMarks(text)) throw badRequest("A line can't have characters that reverse or hide text.");
  const row = await context.db
    .prepare("INSERT INTO lobby (fid, time, text) VALUES (?, ?, ?) RETURNING id")
    .bind(viewer.fid, context.now, text)
    .first<{ id: number }>();
  // Everyone with the room open reads now, rather than at their next read. After the answer, not before it.
  context.waitUntil(pokeLobby(context));
  const face = (await faces(context, [viewer.fid])).get(viewer.fid);
  return json({
    id: row!.id, fid: viewer.fid, username: face?.username ?? "", avatar: face?.avatar ?? null,
    time: context.now, text, ends: context.now + lasts(request),
  }, 201);
}

/**
 * GET /lobby/live: a WebSocket that says "new" whenever the room changes, for an app with the room open
 * (lobby-hub.ts). The app reads GET /lobby when told, so this sends nothing a read wouldn't. 404 on a
 * network without the Lobby or the hub; 426 to anything but a WebSocket upgrade.
 */
export async function live(context: Context, viewer: Viewer, request: Request) {
  requireLobby(context);
  const hub = context.env.LOBBY_HUB;
  if (!hub) throw notFound();
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") throw new HttpError(426, "Ask for a WebSocket.");
  const address = `https://lobby/live?fid=${viewer.fid}&until=${context.now + LIVE_SECONDS}`;
  return hub.get(hub.idFromName("lobby")).fetch(address, { headers: { upgrade: "websocket" } });
}

/** Tells the live room it changed. Quiet when it fails: apps read every 20 seconds besides. */
export async function pokeLobby(context: Context) {
  const hub = context.env.LOBBY_HUB;
  if (!hub) return;
  try {
    await hub.get(hub.idFromName("lobby")).poke();
  } catch (error) {
    console.error(error);
  }
}

/** The hourly job: lines past their six hours, and presence nobody has renewed in an hour. */
export function expireLobbyStatements(context: Context): D1PreparedStatement[] {
  return [
    context.db.prepare("DELETE FROM lobby WHERE time <= ?").bind(context.now - LOBBY_SECONDS),
    context.db.prepare("DELETE FROM lobby_here WHERE seen <= ?").bind(context.now - HERE_KEPT),
  ];
}
