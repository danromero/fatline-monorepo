import type { NoteKind } from "../protocol/push.ts";

/**
 * The cap on notes about new posts, kept apart from push.ts so the tests can run it without a Worker.
 * push.ts counts in the database (PUSH_SQL.capped) and holds every note it sends to this.
 */

/** The most notes about new posts a device set to twice a day is sent in a day on its own clock. */
export const DIGEST_CAP = 2;

/**
 * Which of `outgoing` may go, given `counted`, the network keys of the devices set to twice a day
 * that are still inside their day's cap. Only notes about new posts are held to it: all posts hears
 * every one, twice a day at most DIGEST_CAP a day, and replies and mentions or off none. A reply, a
 * mention, "You're in", the admin's requests and reports, and a test always go.
 */
export function withinCap<T extends { target: { network_key: string; level: string }; note: { kind: NoteKind } }>(outgoing: T[], counted: Set<string>): T[] {
  return outgoing.filter(({ target, note }) =>
    note.kind !== "post" || target.level === "all" || (target.level === "digest" && counted.has(target.network_key)));
}
