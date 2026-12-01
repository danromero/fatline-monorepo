import type { Context } from "./env.ts";
import { problem } from "./http.ts";

/**
 * What a member can do in a day (UTC), so one member can't spend the database's daily allowance or
 * fill the bucket. Each is counted in one `daily_counts` row per member, day, and kind, so checking
 * costs one row read however much they've done. Counting reads first and adds after, so requests sent
 * at the same moment can go a few over.
 */
export const DAILY = {
  /**
   * Rows a member's changes write in a day, as D1 counts them (index entries too), so a post with ten
   * mentions costs what it writes. A post is about 10 to 20; D1's free plan allows 100,000 a day in all.
   */
  writes: 5000,
  /** Pictures. A post takes two at most, so 25 posts with pictures. */
  uploads: 50,
  reports: 20,
  /** Test notifications from Debug, each one relay call. */
  tests: 20,
  /** Sign-ins and joins, counted per account once its key is shown to be its own. The apps need a few a month. */
  signins: 100,
  joins: 50,
  /**
   * Rows a member's reads read in a day, counting only reads of more than FREE_READ rows, so a cached
   * or unchanged answer costs nothing and writes nothing. D1's free plan allows 5 million a day in all,
   * so one member can still spend only a fifth of it. A check of the feed and Activity reads about 700
   * rows when anything on the network changed, and every device signed in as a member checks each minute,
   * all from one budget: 200,000 ran out for one network's admin on November 28, 2026. A network on Workers
   * Paid, where D1 has no daily allowance to run out, turns it off with DAILY_READS=off (env.ts). Reads
   * are counted either way, for the admin's Usage page.
   */
  reads: 1_000_000,
} as const;

/** A read of up to this many rows is free: answers from the cache, 304s, and small lists. */
export const FREE_READ = 100;

export type DailyKind = keyof typeof DAILY;

const day = (context: Context) => Math.floor(context.now / 86400);

/** Today (UTC), as `daily_counts` numbers days. */
export const today = day;

/** Today's count of `kind` for `fid`, as a statement to run alone or in a validation batch. */
export function dailyCountStatement(context: Context, fid: number, kind: DailyKind) {
  return context.db.prepare("SELECT count FROM daily_counts WHERE fid = ? AND day = ? AND kind = ?").bind(fid, day(context), kind);
}

/** Throws 429 with `message` when `count` has reached today's `kind` limit. */
export function enforceDaily(count: number | null | undefined, kind: DailyKind, message: string) {
  if ((count ?? 0) >= DAILY[kind]) throw problem("daily-limit", message);
}

/** Throws 429 with `message` when `fid` has used up today's `kind`. */
export async function checkDaily(context: Context, fid: number, kind: DailyKind, message: string) {
  const row = await dailyCountStatement(context, fid, kind).first<{ count: number }>();
  enforceDaily(row?.count, kind, message);
}

/** Counts `amount` more of `kind` for `fid` today, one unless said. A statement, to run alone or in a batch. */
export function countDaily(context: Context, fid: number, kind: DailyKind, amount = 1) {
  return context.db
    .prepare("INSERT INTO daily_counts (fid, day, kind, count) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (fid, day, kind) DO UPDATE SET count = count + ?4")
    .bind(fid, day(context), kind, Math.max(1, Math.ceil(amount)));
}

/** How many days back a member's reads are kept, for the admin's Usage page. Every other count goes after a day. */
export const READS_KEPT_DAYS = 30;

/**
 * Counts one read of `rows` database rows for `fid` today: the rows as `reads`, which the daily limit
 * checks, and the read itself as `read_requests`, which nothing limits and only Usage shows. One batch.
 */
export async function countRead(context: Context, fid: number, rows: number) {
  await context.db.batch([
    countDaily(context, fid, "reads", rows),
    context.db
      .prepare("INSERT INTO daily_counts (fid, day, kind, count) VALUES (?1, ?2, 'read_requests', 1) ON CONFLICT (fid, day, kind) DO UPDATE SET count = count + 1")
      .bind(fid, day(context)),
  ]);
}

export interface ReadUsage {
  fid: number;
  username: string | null;
  /** Rows and reads today (UTC), in the 7 days ending today, and in the READS_KEPT_DAYS ending today. */
  rows: [number, number, number];
  reads: [number, number, number];
}

/** Who read the most, by rows in the last 7 days, then in all the days shown. Someone no longer a member shows by FID. */
export async function readUsage(context: Context, most = 200): Promise<ReadUsage[]> {
  const sum = (kind: string, since: string) => `SUM(CASE WHEN c.kind = '${kind}' AND c.day > ${since} THEN c.count ELSE 0 END)`;
  const rows = await context.db
    .prepare(`SELECT c.fid, m.username,
        ${sum("reads", "?1 - 1")} AS rows1, ${sum("reads", "?1 - 7")} AS rows7, ${sum("reads", "?1 - ?2")} AS rows30,
        ${sum("read_requests", "?1 - 1")} AS reads1, ${sum("read_requests", "?1 - 7")} AS reads7, ${sum("read_requests", "?1 - ?2")} AS reads30
      FROM daily_counts c LEFT JOIN members m ON m.fid = c.fid
      WHERE c.kind IN ('reads', 'read_requests') GROUP BY c.fid ORDER BY rows7 DESC, rows30 DESC, c.fid LIMIT ?3`)
    .bind(day(context), READS_KEPT_DAYS, most)
    .all<{ fid: number; username: string | null; rows1: number; rows7: number; rows30: number; reads1: number; reads7: number; reads30: number }>();
  return rows.results.map((row) => ({ fid: row.fid, username: row.username, rows: [row.rows1, row.rows7, row.rows30], reads: [row.reads1, row.reads7, row.reads30] }));
}

/** Counts too old to keep, for the hourly job to delete: reads past READS_KEPT_DAYS, the rest before yesterday. */
export function oldCounts(context: Context) {
  return context.db
    .prepare("DELETE FROM daily_counts WHERE day < ?2 AND (day < ?1 OR kind NOT IN ('reads', 'read_requests'))")
    .bind(day(context) - READS_KEPT_DAYS, day(context) - 1);
}
