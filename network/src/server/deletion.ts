import type { Context } from "./env.ts";

/**
 * Deletes the posts and replies `where` matches, following docs/NETWORK.md: one with replies left
 * becomes a placeholder, anything else goes entirely, and a placeholder goes once its last reply does.
 * `where` is a condition on the posts table, with `params` bound for it in each statement.
 */
export function deletionStatements(context: Context, where: string, params: unknown[]): D1PreparedStatement[] {
  const db = context.db;
  const matching = `SELECT hash FROM posts WHERE ${where}`;
  return [
    db.prepare(`INSERT INTO removed (hash, fid, removed) SELECT hash, fid, ? FROM posts WHERE (${where}) AND deleted IS NULL ON CONFLICT (hash) DO NOTHING`)
      .bind(context.now, ...params),
    db.prepare(`DELETE FROM likes WHERE post IN (${matching})`).bind(...params),
    db.prepare(`DELETE FROM mentions WHERE post IN (${matching})`).bind(...params),
    // A quote goes with the post quoting and with the post quoted, so activity never shows one of them gone.
    db.prepare(`DELETE FROM quotes WHERE post IN (${matching})`).bind(...params),
    db.prepare(`DELETE FROM quotes WHERE quoted IN (${matching})`).bind(...params),
    // A story's views go with it.
    db.prepare(`DELETE FROM story_views WHERE post IN (${matching})`).bind(...params),
    // A post or reply with replies becomes a placeholder first, so deleting one under it can take it.
    db.prepare(`UPDATE posts SET deleted = ?, text = '', mentions = '[]', embeds = '[]', message = NULL
      WHERE (${where}) AND deleted IS NULL AND EXISTS (SELECT 1 FROM posts r WHERE r.parent = posts.hash)`)
      .bind(context.now, ...params),
    db.prepare(`DELETE FROM posts WHERE (${where}) AND deleted IS NULL
      AND NOT EXISTS (SELECT 1 FROM posts r WHERE r.parent = posts.hash)`).bind(...params),
    // Triggers (migrations.ts) do the rest: a placeholder goes with its last reply, a post's images and
    // links with it, and a link's preview with the last post that has it. A trigger can't take a
    // placeholder it emptied by taking another, so these sweep chains of them, a level each.
    ...[1, 2, 3].map(() => db.prepare("DELETE FROM posts WHERE deleted IS NOT NULL AND reply_count = 0")),
  ];
}

/**
 * Ends every device of someone's: their device keys and network keys stop working, their passkeys go,
 * since whoever held a device could have made one, and their sessions, admin page sign-ins, and
 * notifications end. Nothing they posted goes. To come back, they open a welcome-back link from the
 * admin (welcomeback.ts).
 */
export function signOutStatements(context: Context, fid: number): D1PreparedStatement[] {
  const db = context.db;
  return [
    db.prepare("UPDATE device_keys SET revoked = ? WHERE fid = ? AND revoked IS NULL").bind(context.now, fid),
    db.prepare("UPDATE network_keys SET revoked = ? WHERE fid = ? AND revoked IS NULL").bind(context.now, fid),
    db.prepare("DELETE FROM passkeys WHERE fid = ?").bind(fid),
    db.prepare("DELETE FROM welcome_back WHERE fid = ?").bind(fid),
    db.prepare("DELETE FROM push_targets WHERE fid = ?").bind(fid),
    db.prepare("DELETE FROM sessions WHERE fid = ?").bind(fid),
    db.prepare("DELETE FROM admin_links WHERE fid = ?").bind(fid),
    db.prepare("DELETE FROM admin_sessions WHERE fid = ?").bind(fid),
  ];
}

/** Takes someone out of the network: everything they posted or liked, their keys, their sessions, and their notifications. */
export function removalStatements(context: Context, fid: number, options: { block: boolean; by: number | null; username: string | null }) {
  const db = context.db;
  const statements = [
    ...deletionStatements(context, "fid = ?", [fid]),
    db.prepare("DELETE FROM likes WHERE fid = ?").bind(fid),
    db.prepare("DELETE FROM story_views WHERE fid = ?").bind(fid),
    db.prepare("DELETE FROM lobby WHERE fid = ?").bind(fid),
    db.prepare("DELETE FROM lobby_here WHERE fid = ?").bind(fid),
    db.prepare("DELETE FROM mutes WHERE fid = ? OR muted = ?").bind(fid, fid),
    db.prepare("DELETE FROM reports WHERE fid = ?").bind(fid),
    db.prepare("UPDATE network_keys SET revoked = ? WHERE fid = ? AND revoked IS NULL").bind(context.now, fid),
    // Ways back in go with the account, so one that joins again starts from nothing. A device key a
    // custody address approved before the network left Farcaster stays, and lets nobody in: such a
    // device joins only as the member it belonged to (join.ts). One the network took itself goes, unless the person is blocked: then it stays, ended, so the same
    // device can't open another account (accounts.ts).
    db.prepare("DELETE FROM passkeys WHERE fid = ?").bind(fid),
    db.prepare("DELETE FROM welcome_back WHERE fid = ?").bind(fid),
    options.block
      ? db.prepare("UPDATE device_keys SET revoked = ?1 WHERE fid = ?2 AND how != 'custody' AND revoked IS NULL").bind(context.now, fid)
      : db.prepare("DELETE FROM device_keys WHERE fid = ? AND how != 'custody'").bind(fid),
    // Their posts are gone, and a placeholder left for others' replies has no message to check.
    db.prepare("DELETE FROM key_approvals WHERE fid = ?").bind(fid),
    db.prepare("DELETE FROM push_targets WHERE fid = ?").bind(fid),
    db.prepare("DELETE FROM sessions WHERE fid = ?").bind(fid),
    db.prepare("DELETE FROM members WHERE fid = ?").bind(fid),
  ];
  if (options.block) {
    statements.push(
      db.prepare("INSERT INTO blocks (fid, username, blocked, by) VALUES (?, ?, ?, ?) ON CONFLICT (fid) DO NOTHING")
        .bind(fid, options.username, context.now, options.by),
    );
  }
  return statements;
}
