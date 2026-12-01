import type { Context, Viewer } from "./env.ts";
import { badRequest, noContent, readJSON } from "./http.ts";
import { logStatement, usernames } from "./store.ts";
import type { SavedPost } from "./feedback.ts";

/**
 * Errors from the apps (docs/NETWORK.md, Errors from the apps). Each time an app shows an error from
 * this network, or can't read its answer, it sends one line: what it said, the request, and the status.
 * Nothing when it couldn't reach the network. They're kept for the admin pages' Errors tab and the
 * admin's Activity until the admin deletes them, at most the newest KEPT.
 */

/** Lines a day per member. Past that, the route still answers 204 and keeps nothing. */
export const DAILY_ERRORS = 100;
/** The most kept. Each new one past it takes the oldest. */
const KEPT = 1000;
const MESSAGE_CHARACTERS = 300;
const REQUEST_CHARACTERS = 120;
const DAY = 24 * 60 * 60;
/** What Activity shows the admin: the newest of each, errors and feedback copies, merged. */
const INBOX = 50;

/**
 * Text on one line: controls, line breaks, and characters that hide or reverse text become spaces, runs
 * of spaces become one, and past `characters` it's cut with an ellipsis. An app's error is never refused
 * for its words, only kept tidy.
 */
export function oneLine(value: unknown, characters: number): string {
  if (typeof value !== "string") return "";
  const tidy = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}ᅟᅠㅤﾠ]/gu, " ").replace(/\s+/g, " ").trim();
  const each = [...tidy];
  return each.length > characters ? `${each.slice(0, characters - 1).join("").trimEnd()}…` : tidy;
}

/** The app and build from the request's `Fatline-App` header, such as `iphone/0.5`, or "". */
function appOf(request: Request) {
  const header = request.headers.get("fatline-app")?.trim() ?? "";
  return /^[a-z]{1,16}\/[0-9A-Za-z.+-]{1,24}$/i.test(header) ? header : "";
}

/** POST /errors: `{ "message", "request", "status" }`. Answers 204, kept or not. */
export async function reportError(context: Context, viewer: Viewer, request: Request) {
  const body = await readJSON(request, 4 * 1024);
  const message = oneLine(body.message, MESSAGE_CHARACTERS);
  if (!message) throw badRequest("message should be the error's words.");
  const requested = oneLine(body.request, REQUEST_CHARACTERS);
  const status = body.status ?? null;
  if (status !== null && !(Number.isInteger(status) && (status as number) >= 0 && (status as number) <= 999)) {
    throw badRequest("status should be a number from 0 to 999.");
  }
  const db = context.db;
  const today = await db.prepare("SELECT COUNT(*) AS n FROM app_errors WHERE fid = ? AND time > ?").bind(viewer.fid, context.now - DAY)
    .first<{ n: number }>();
  if ((today?.n ?? 0) >= DAILY_ERRORS) return noContent();
  await db.batch([
    db.prepare("INSERT INTO app_errors (fid, time, app, request, status, message) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(viewer.fid, context.now, appOf(request), requested, status, message),
    // Ids only grow while the newest is kept, so this reads only what it deletes.
    db.prepare(`DELETE FROM app_errors WHERE id <= (SELECT MAX(id) FROM app_errors) - ${KEPT}`),
  ]);
  return noContent();
}

export interface ErrorRow {
  id: number;
  fid: number;
  time: number;
  app: string;
  request: string;
  status: number | null;
  message: string;
}

/** The newest errors, at most `limit`, for the Errors tab. */
export async function recentErrors(context: Context, limit: number) {
  return (await context.db.prepare(`SELECT id, fid, time, app, request, status, message FROM app_errors ORDER BY id DESC LIMIT ${limit}`)
    .all<ErrorRow>()).results;
}

/** What an error says besides its words: the request, the status, and the build. */
export const errorDetail = (row: Pick<ErrorRow, "request" | "status" | "app">) =>
  [row.request, row.status ? String(row.status) : "", row.app].filter(Boolean).join(" · ");

/**
 * Deletes the errors from `oldest` to `newest` by id: what the Errors tab listed, all of it, since it
 * lists the newest ones in order. One that came after the page was read stays. Answers how many went.
 */
export async function deleteErrors(context: Context, viewer: Viewer, oldest: number, newest: number) {
  if (!Number.isSafeInteger(oldest) || !Number.isSafeInteger(newest) || oldest < 1 || newest < oldest) throw badRequest("Pick errors to delete.");
  const [deleted] = await context.db.batch([
    context.db.prepare("DELETE FROM app_errors WHERE id BETWEEN ? AND ?").bind(oldest, newest),
  ]);
  const count = deleted!.meta.changes;
  if (count) await logStatement(context, viewer.fid, `deleted ${count === 1 ? "1 error" : `${count} errors`}`, { count }).run();
  return count;
}

/** One error or feedback copy in the admin's Activity. `id` is the error's number, or the post's hash. */
export interface InboxItem {
  kind: "error" | "feedback";
  id: string;
  time: number;
  fid: number;
  username: string;
  text: string;
  /** An error's request, status, and build, such as "POST /messages · 500 · iphone/0.5". */
  detail?: string;
}

/**
 * The newest errors and feedback copies, newest first, for `GET /activity?inbox=1` from the admin. A
 * copy names its author as they were when it was saved; an error, as they are now.
 */
export async function inbox(context: Context): Promise<InboxItem[]> {
  const db = context.db;
  const [errors, feedback] = await db.batch([
    db.prepare(`SELECT id, fid, time, app, request, status, message FROM app_errors ORDER BY id DESC LIMIT ${INBOX}`),
    db.prepare(`SELECT post, fid, saved, conversation FROM feedback ORDER BY saved DESC LIMIT ${INBOX}`),
  ]);
  const names = await usernames(context);
  const items: InboxItem[] = [
    ...(errors!.results as unknown as ErrorRow[]).map((row): InboxItem => {
      const detail = errorDetail(row);
      return {
        kind: "error", id: String(row.id), time: row.time, fid: row.fid, username: names.get(row.fid) ?? `!${row.fid}`,
        text: row.message, ...(detail ? { detail } : {}),
      };
    }),
    ...(feedback!.results as unknown as { post: string; fid: number; saved: number; conversation: string }[]).map((row): InboxItem => {
      const self = (JSON.parse(row.conversation) as SavedPost[]).find((saved) => saved.depth === 0);
      return {
        kind: "feedback", id: row.post, time: row.saved, fid: row.fid, username: self?.username ?? names.get(row.fid) ?? `!${row.fid}`,
        text: oneLine(self?.text ?? "", MESSAGE_CHARACTERS),
      };
    }),
  ];
  return items.sort((a, b) => b.time - a.time || (b.kind > a.kind ? 1 : b.kind < a.kind ? -1 : 0)).slice(0, INBOX);
}
