import { deletionStatements } from "./deletion.ts";
import { collect } from "./media.ts";
import type { Context } from "./env.ts";
import { settings } from "./store.ts";
import type { Retention } from "./store.ts";
import { oldCounts } from "./daily.ts";
import { sendDigests } from "./push.ts";
import { expireStories, expireStoryReplies } from "./stories.ts";
import { expireLobbyStatements } from "./lobby.ts";

const DAY = 24 * 60 * 60;
/** How long each retention keeps a post: null keeps it. */
const KEEPS: Record<Retention, number | null> = { forever: null, "30 days": 30 * DAY, "14 days": 14 * DAY };

/** Runs every hour. */
export async function hourly(context: Context) {
  await expireStories(context);
  await expireStoryReplies(context);
  await expire(context);
  await sendDigests(context).catch((error) => console.error("summaries failed", String(error)));
  await context.db.batch([
    context.db.prepare("DELETE FROM used_signatures WHERE expires < ?").bind(context.now),
    context.db.prepare("DELETE FROM sessions WHERE expires < ?").bind(context.now),
    context.db.prepare("DELETE FROM admin_links WHERE expires < ?").bind(context.now),
    context.db.prepare("DELETE FROM admin_sessions WHERE expires < ?").bind(context.now),
    oldCounts(context),
    ...expireLobbyStatements(context),
    // Timestamps more than a day old are refused anyway, so two days is enough to stop a deleted post coming back.
    context.db.prepare("DELETE FROM removed WHERE removed < ?").bind(context.now - 2 * DAY),
  ]);
  await collect(context);
}

/** When retention is 30 or 14 days, deletes each post and reply that long after its timestamp. The pictures they used go after. */
export async function expire(context: Context) {
  const keep = KEEPS[(await settings(context)).retention];
  if (keep === null) return;
  await context.db.batch(deletionStatements(context, "time < ?", [context.now - keep]));
}
