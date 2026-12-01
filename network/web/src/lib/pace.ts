/**
 * How often the app, left in a tab that shows, checks the network: each minute while it's been used in
 * the last five, then every five until it's used again, which checks at once. A tab left open all day
 * otherwise reads the feed and Activity 1,440 times for no one. The iPhone's PollPace is the same rule.
 */

/** How long after the last key, click or scroll the app counts as in use, and how far apart checks are once it isn't. */
export const IDLE_AFTER_MS = 5 * 60_000;
/** The minute between checks while in use. */
export const TICK_MS = 60_000;
/** Checks come on the minute's tick, so one a few seconds short of due still goes. */
const SLACK_MS = 5_000;

/** Whether the minute's tick at `now` should check, given when the app was last used and last checked. */
export const due = (now: number, usedAt: number, checkedAt: number) => now - usedAt < IDLE_AFTER_MS || now - checkedAt >= IDLE_AFTER_MS - SLACK_MS;

/** Whether using the app at `now` ends a stretch of leaving it alone, so it should check now and not at the next tick. */
export const returns = (now: number, usedAt: number) => now - usedAt >= IDLE_AFTER_MS;
