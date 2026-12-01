/**
 * The database's tables. The Worker applies any it hasn't yet on its first request, so a fresh deploy
 * needs no migration step. Add new migrations at the end. Never change one that has shipped.
 */
/** Moves the version from even to odd, for the version triggers below. */
const CHANGED = `INSERT INTO settings (key, value) VALUES ('version', '1')
  ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 WHERE CAST(value AS INTEGER) % 2 = 0`;

/** Moves `key` in settings from even to odd, as CHANGED does the version, for the read tags (store.ts, versionTag). */
const moved = (key: string) => `INSERT INTO settings (key, value) VALUES ('${key}', '1')
  ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 WHERE CAST(value AS INTEGER) % 2 = 0`;

/**
 * Moves the Activity count of each member `which` names (`= x`, `IN (a, b)`, or `IN (SELECT …)`) from
 * even to odd. Only a member who has read Activity has a row (versionTag makes it), so nobody else costs a write.
 */
const activityOf = (which: string) => `UPDATE member_versions SET activity = activity + 1 WHERE fid ${which} AND activity % 2 = 0`;

/**
 * Moves the Activity of everyone it lists the post with hash `hash` for, given its author and parent's
 * author: them, whom it mentions, and whose post it quotes. Separate statements, since one over a UNION
 * reads its temporary table too.
 */
const activityOfPost = (hash: string, fid: string, parentFid: string) => [
  activityOf(`IN (${fid}, ${parentFid})`),
  activityOf(`IN (SELECT fid FROM mentions WHERE post = ${hash})`),
  activityOf(`IN (SELECT quoted_fid FROM quotes WHERE post = ${hash})`),
].join("; ");

/**
 * The post a stored link names when it's a post link, `https://<any host>/p/<hash>`, lowercase, for the
 * migration that fills quotes. Migrations don't know the network's address, so the host isn't checked:
 * the hash must name a post here, and a post's hash is its own signed bytes, which only this network has.
 */
const LINK_URL = "json_extract(j.value, '$.url')";
const LINK_REST = `substr(${LINK_URL}, 9)`;
const LINK_PATH = `substr(${LINK_REST}, instr(${LINK_REST}, '/'))`;
const LINKED_POST = `CASE WHEN lower(substr(${LINK_URL}, 1, 8)) = 'https://' AND instr(${LINK_REST}, '/') > 1
  AND length(${LINK_PATH}) = 45 AND lower(substr(${LINK_PATH}, 1, 5)) = '/p/0x' THEN lower(substr(${LINK_PATH}, 4)) END`;

export const MIGRATIONS: string[][] = [
  [
    `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    // identity is "farcaster" for now. Email accounts can come later without changing what a row means.
    `CREATE TABLE members (
      fid INTEGER PRIMARY KEY, identity TEXT NOT NULL DEFAULT 'farcaster', username TEXT,
      display_name TEXT NOT NULL DEFAULT '', bio TEXT NOT NULL DEFAULT '', avatar_media TEXT, farcaster_avatar TEXT,
      role TEXT NOT NULL DEFAULT 'member', custody TEXT NOT NULL, joined INTEGER NOT NULL, checked INTEGER NOT NULL)`,
    `CREATE TABLE device_keys (
      key TEXT PRIMARY KEY, fid INTEGER NOT NULL, custody TEXT NOT NULL, issued_at INTEGER NOT NULL,
      signature TEXT NOT NULL, added INTEGER NOT NULL, revoked INTEGER)`,
    `CREATE TABLE network_keys (
      key TEXT PRIMARY KEY, fid INTEGER NOT NULL, device_key TEXT NOT NULL, issued INTEGER NOT NULL,
      signature TEXT NOT NULL, added INTEGER NOT NULL, revoked INTEGER)`,
    `CREATE INDEX network_keys_by_fid ON network_keys (fid)`,
    // token is the SHA-256 of the session token, so the database alone can't sign anyone in.
    `CREATE TABLE sessions (token TEXT PRIMARY KEY, fid INTEGER NOT NULL, network_key TEXT NOT NULL, expires INTEGER NOT NULL)`,
    `CREATE INDEX sessions_by_fid ON sessions (fid)`,
    `CREATE TABLE used_signatures (signature TEXT PRIMARY KEY, expires INTEGER NOT NULL)`,
    `CREATE TABLE join_requests (
      fid INTEGER PRIMARY KEY, username TEXT, avatar TEXT, custody TEXT NOT NULL, requested INTEGER NOT NULL, status TEXT NOT NULL)`,
    `CREATE TABLE invites (
      code TEXT PRIMARY KEY, uses_left INTEGER, expires INTEGER, created INTEGER NOT NULL, created_by INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0, revoked INTEGER)`,
    `CREATE TABLE blocks (fid INTEGER PRIMARY KEY, username TEXT, blocked INTEGER NOT NULL, by INTEGER)`,
    // A deleted post with replies stays as a placeholder: deleted is set, and text, embeds, and message are cleared.
    `CREATE TABLE posts (
      hash TEXT PRIMARY KEY, fid INTEGER NOT NULL, time INTEGER NOT NULL, parent TEXT, text TEXT NOT NULL,
      mentions TEXT NOT NULL, embeds TEXT NOT NULL, message TEXT, deleted INTEGER, received INTEGER NOT NULL)`,
    `CREATE INDEX posts_by_parent_and_time ON posts (parent, time DESC, hash DESC)`,
    `CREATE INDEX posts_by_fid ON posts (fid)`,
    `CREATE INDEX posts_by_time ON posts (time)`,
    `CREATE TABLE mentions (post TEXT NOT NULL, fid INTEGER NOT NULL, author INTEGER NOT NULL, time INTEGER NOT NULL, PRIMARY KEY (post, fid))`,
    `CREATE INDEX mentions_by_fid ON mentions (fid, time DESC)`,
    // Hashes of deleted posts, so the same bytes can't add them again while their timestamp is still accepted.
    `CREATE TABLE removed (hash TEXT PRIMARY KEY, fid INTEGER NOT NULL, removed INTEGER NOT NULL)`,
    `CREATE TABLE likes (post TEXT NOT NULL, fid INTEGER NOT NULL, time INTEGER NOT NULL, message TEXT NOT NULL, PRIMARY KEY (post, fid))`,
    `CREATE INDEX likes_by_fid ON likes (fid)`,
    `CREATE TABLE mutes (fid INTEGER NOT NULL, muted INTEGER NOT NULL, PRIMARY KEY (fid, muted))`,
    `CREATE TABLE reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT, post TEXT NOT NULL, post_fid INTEGER NOT NULL, fid INTEGER NOT NULL,
      note TEXT NOT NULL, created INTEGER NOT NULL, resolved INTEGER)`,
    `CREATE TABLE admin_log (id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, admin INTEGER, action TEXT NOT NULL, detail TEXT NOT NULL)`,
  ],
  [
    // One-time links from the app into the admin pages, and the browser sessions they start. Tokens are stored as SHA-256.
    `CREATE TABLE admin_links (token TEXT PRIMARY KEY, fid INTEGER NOT NULL, expires INTEGER NOT NULL)`,
    `CREATE TABLE admin_sessions (token TEXT PRIMARY KEY, fid INTEGER NOT NULL, csrf TEXT NOT NULL, expires INTEGER NOT NULL)`,
  ],
  [
    // Images in R2, by ID. kind is "upload", "avatar" (a Farcaster picture copied in), or "preview" (a link's picture).
    // attached is set once a post or profile uses an upload, so it goes as soon as nothing does.
    `CREATE TABLE media (
      id TEXT PRIMARY KEY, fid INTEGER, kind TEXT NOT NULL, type TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
      bytes INTEGER NOT NULL, created INTEGER NOT NULL, attached INTEGER NOT NULL DEFAULT 0)`,
    `CREATE INDEX media_by_fid ON media (fid)`,
    `CREATE TABLE link_previews (url TEXT PRIMARY KEY, title TEXT, description TEXT, image TEXT, fetched INTEGER NOT NULL)`,
    `ALTER TABLE members ADD COLUMN farcaster_media TEXT`,
  ],
  [
    // The FIDs the admin follows on Farcaster, as of the last time the admin pulled them on Settings.
    `CREATE TABLE follows (fid INTEGER PRIMARY KEY)`,
  ],
  [
    // Which post uses which image and which link, so the cleanup finds what's unused by index rather
    // than by reading every post's embeds. Filled in from the posts already here.
    `CREATE TABLE post_media (post TEXT NOT NULL, media TEXT NOT NULL, PRIMARY KEY (post, media))`,
    `CREATE INDEX post_media_by_media ON post_media (media)`,
    `CREATE TABLE post_links (post TEXT NOT NULL, url TEXT NOT NULL, PRIMARY KEY (post, url))`,
    `CREATE INDEX post_links_by_url ON post_links (url)`,
    `INSERT OR IGNORE INTO post_media (post, media) SELECT p.hash, json_extract(e.value, '$.id') FROM posts p, json_each(p.embeds) e
      WHERE json_extract(e.value, '$.kind') = 'image'`,
    `INSERT OR IGNORE INTO post_links (post, url) SELECT p.hash, json_extract(e.value, '$.url') FROM posts p, json_each(p.embeds) e
      WHERE json_extract(e.value, '$.kind') = 'link'`,
    `CREATE INDEX members_by_avatar_media ON members (avatar_media)`,
    `CREATE INDEX members_by_farcaster_media ON members (farcaster_media)`,
    `CREATE INDEX link_previews_by_image ON link_previews (image)`,
  ],
  [
    // What each member did today, by kind, for the daily limits in daily.ts. Old days go hourly.
    `CREATE TABLE daily_counts (fid INTEGER NOT NULL, day INTEGER NOT NULL, kind TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (fid, day, kind))`,
  ],
  [
    // Uploads nothing ever used, by age, so the hourly cleanup reads only what goes.
    `CREATE INDEX media_by_kind_attached_created ON media (kind, attached, created)`,
  ],
  [
    // A FID's device keys, which every join from a new device counts.
    `CREATE INDEX device_keys_by_fid ON device_keys (fid)`,
  ],
  [
    // Placeholders only: top-level posts deleted while they had replies. Every delete checks them.
    `CREATE INDEX posts_placeholders ON posts (hash) WHERE parent IS NULL AND deleted IS NOT NULL`,
  ],
  [
    // Each post keeps its reply and like counts, so a feed or thread reads one row a post, not every
    // reply and like. Triggers keep them right on every path that adds or deletes one.
    `ALTER TABLE posts ADD COLUMN reply_count INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE posts ADD COLUMN like_count INTEGER NOT NULL DEFAULT 0`,
    `UPDATE posts SET reply_count = (SELECT COUNT(*) FROM posts r WHERE r.parent = posts.hash),
      like_count = (SELECT COUNT(*) FROM likes l WHERE l.post = posts.hash)`,
    `CREATE TRIGGER posts_reply_added AFTER INSERT ON posts WHEN NEW.parent IS NOT NULL
      BEGIN UPDATE posts SET reply_count = reply_count + 1 WHERE hash = NEW.parent; END`,
    `CREATE TRIGGER posts_reply_removed AFTER DELETE ON posts WHEN OLD.parent IS NOT NULL
      BEGIN UPDATE posts SET reply_count = reply_count - 1 WHERE hash = OLD.parent; END`,
    `CREATE TRIGGER likes_added AFTER INSERT ON likes BEGIN UPDATE posts SET like_count = like_count + 1 WHERE hash = NEW.post; END`,
    `CREATE TRIGGER likes_removed AFTER DELETE ON likes BEGIN UPDATE posts SET like_count = like_count - 1 WHERE hash = OLD.post; END`,
  ],
  [
    // A placeholder goes the moment its last reply does, in the trigger, so no delete reads them all.
    `DROP TRIGGER posts_reply_removed`,
    `CREATE TRIGGER posts_reply_removed AFTER DELETE ON posts WHEN OLD.parent IS NOT NULL
      BEGIN UPDATE posts SET reply_count = reply_count - 1 WHERE hash = OLD.parent;
      DELETE FROM posts WHERE hash = OLD.parent AND deleted IS NOT NULL AND reply_count = 0; END`,
    `DELETE FROM posts WHERE parent IS NULL AND deleted IS NOT NULL AND reply_count = 0`,
  ],
  [
    // A reply keeps its parent's author, so a member's activity reads replies to them by index, newest
    // first, stopping at a page, instead of every post they ever wrote.
    `ALTER TABLE posts ADD COLUMN parent_fid INTEGER`,
    `UPDATE posts SET parent_fid = (SELECT p.fid FROM posts p WHERE p.hash = posts.parent) WHERE parent IS NOT NULL`,
    `CREATE INDEX posts_by_parent_fid ON posts (parent_fid, time DESC, hash DESC) WHERE parent_fid IS NOT NULL`,
  ],
  [
    // Triggers keep what uses what, on every path that writes a post, a preview, or a profile, so
    // nothing can forget: each post's images and links, and each image's count of uses. A link's
    // preview goes with the last post that has the link. Cleanup then reads only unused images.
    `ALTER TABLE media ADD COLUMN uses INTEGER NOT NULL DEFAULT 0`,
    // Posts an older deploy wrote, and rows whose post or link is gone, as the hourly catch-up and daily tidy did.
    `INSERT OR IGNORE INTO post_media (post, media) SELECT p.hash, json_extract(e.value, '$.id') FROM posts p, json_each(p.embeds) e
      WHERE json_extract(e.value, '$.kind') = 'image'`,
    `INSERT OR IGNORE INTO post_links (post, url) SELECT p.hash, json_extract(e.value, '$.url') FROM posts p, json_each(p.embeds) e
      WHERE json_extract(e.value, '$.kind') = 'link'`,
    `DELETE FROM post_media WHERE NOT EXISTS (SELECT 1 FROM posts WHERE hash = post_media.post)`,
    `DELETE FROM post_links WHERE NOT EXISTS (SELECT 1 FROM posts WHERE hash = post_links.post)`,
    `DELETE FROM link_previews WHERE NOT EXISTS (SELECT 1 FROM post_links WHERE url = link_previews.url)`,
    `DELETE FROM settings WHERE key = 'posts_indexed'`,
    `UPDATE media SET uses = (SELECT COUNT(*) FROM post_media WHERE media = media.id) + (SELECT COUNT(*) FROM link_previews WHERE image = media.id)
      + (SELECT COUNT(*) FROM members WHERE avatar_media = media.id) + (SELECT COUNT(*) FROM members WHERE farcaster_media = media.id)`,
    // attached now means something has used it once, so it goes as soon as nothing does.
    `UPDATE media SET attached = 1 WHERE uses > 0`,
    `DROP INDEX media_by_kind_attached_created`,
    `CREATE INDEX media_unused ON media (attached, created) WHERE uses = 0`,

    `CREATE TRIGGER posts_embeds_added AFTER INSERT ON posts BEGIN
      INSERT OR IGNORE INTO post_media (post, media) SELECT NEW.hash, json_extract(value, '$.id') FROM json_each(NEW.embeds) WHERE json_extract(value, '$.kind') = 'image';
      INSERT OR IGNORE INTO post_links (post, url) SELECT NEW.hash, json_extract(value, '$.url') FROM json_each(NEW.embeds) WHERE json_extract(value, '$.kind') = 'link'; END`,
    `CREATE TRIGGER posts_embeds_removed AFTER DELETE ON posts BEGIN
      DELETE FROM post_media WHERE post = OLD.hash; DELETE FROM post_links WHERE post = OLD.hash; END`,
    // A post that becomes a placeholder keeps nothing.
    `CREATE TRIGGER posts_embeds_changed AFTER UPDATE OF embeds ON posts WHEN OLD.embeds IS NOT NEW.embeds BEGIN
      DELETE FROM post_media WHERE post = OLD.hash; DELETE FROM post_links WHERE post = OLD.hash;
      INSERT OR IGNORE INTO post_media (post, media) SELECT NEW.hash, json_extract(value, '$.id') FROM json_each(NEW.embeds) WHERE json_extract(value, '$.kind') = 'image';
      INSERT OR IGNORE INTO post_links (post, url) SELECT NEW.hash, json_extract(value, '$.url') FROM json_each(NEW.embeds) WHERE json_extract(value, '$.kind') = 'link'; END`,
    `CREATE TRIGGER post_links_removed AFTER DELETE ON post_links WHEN NOT EXISTS (SELECT 1 FROM post_links WHERE url = OLD.url) BEGIN
      DELETE FROM link_previews WHERE url = OLD.url; END`,

    `CREATE TRIGGER post_media_added AFTER INSERT ON post_media BEGIN UPDATE media SET uses = uses + 1, attached = 1 WHERE id = NEW.media; END`,
    `CREATE TRIGGER post_media_removed AFTER DELETE ON post_media BEGIN UPDATE media SET uses = uses - 1 WHERE id = OLD.media; END`,
    `CREATE TRIGGER link_previews_added AFTER INSERT ON link_previews WHEN NEW.image IS NOT NULL BEGIN
      UPDATE media SET uses = uses + 1, attached = 1 WHERE id = NEW.image; END`,
    `CREATE TRIGGER link_previews_removed AFTER DELETE ON link_previews WHEN OLD.image IS NOT NULL BEGIN
      UPDATE media SET uses = uses - 1 WHERE id = OLD.image; END`,
    `CREATE TRIGGER link_previews_image_changed AFTER UPDATE OF image ON link_previews WHEN OLD.image IS NOT NEW.image BEGIN
      UPDATE media SET uses = uses - 1 WHERE id = OLD.image; UPDATE media SET uses = uses + 1, attached = 1 WHERE id = NEW.image; END`,
    `CREATE TRIGGER members_pictures_added AFTER INSERT ON members BEGIN
      UPDATE media SET uses = uses + 1, attached = 1 WHERE id = NEW.avatar_media;
      UPDATE media SET uses = uses + 1, attached = 1 WHERE id = NEW.farcaster_media; END`,
    `CREATE TRIGGER members_pictures_removed AFTER DELETE ON members BEGIN
      UPDATE media SET uses = uses - 1 WHERE id = OLD.avatar_media; UPDATE media SET uses = uses - 1 WHERE id = OLD.farcaster_media; END`,
    `CREATE TRIGGER members_avatar_changed AFTER UPDATE OF avatar_media ON members WHEN OLD.avatar_media IS NOT NEW.avatar_media BEGIN
      UPDATE media SET uses = uses - 1 WHERE id = OLD.avatar_media; UPDATE media SET uses = uses + 1, attached = 1 WHERE id = NEW.avatar_media; END`,
    `CREATE TRIGGER members_farcaster_media_changed AFTER UPDATE OF farcaster_media ON members WHEN OLD.farcaster_media IS NOT NEW.farcaster_media BEGIN
      UPDATE media SET uses = uses - 1 WHERE id = OLD.farcaster_media; UPDATE media SET uses = uses + 1, attached = 1 WHERE id = NEW.farcaster_media; END`,

    // The version moves with anything feeds, threads, and activity show: posts (and with them their
    // likes, replies, and mentions), previews, and members' names and pictures. A change moves it only
    // from even to odd, and versionTag moves it on to even before a reader's tag uses it, so a change
    // after any read always moves it, and a delete of a thousand rows writes it once.
    `UPDATE settings SET value = CAST(value AS INTEGER) * 2 + 2 WHERE key = 'version'`,
    ...[
      ["posts_added", "AFTER INSERT ON posts"], ["posts_changed", "AFTER UPDATE ON posts"], ["posts_removed", "AFTER DELETE ON posts"],
      ["previews_added", "AFTER INSERT ON link_previews"], ["previews_changed", "AFTER UPDATE ON link_previews"],
      ["previews_removed", "AFTER DELETE ON link_previews"], ["members_added", "AFTER INSERT ON members"], ["members_removed", "AFTER DELETE ON members"],
      ["members_changed", `AFTER UPDATE OF username, display_name, avatar_media, farcaster_media ON members WHEN OLD.username IS NOT NEW.username
        OR OLD.display_name IS NOT NEW.display_name OR OLD.avatar_media IS NOT NEW.avatar_media OR OLD.farcaster_media IS NOT NEW.farcaster_media`],
    ].map(([name, when]) => `CREATE TRIGGER version_${name} ${when} BEGIN ${CHANGED}; END`),
  ],
  [
    // A post's own previews of its links, which its author's app read and sent, so the server needn't
    // fetch the page. Each post keeps its own, so nobody can restyle a link someone else posted. The
    // picture is one of the author's uploads, counted like any other use.
    `ALTER TABLE post_links ADD COLUMN title TEXT`,
    `ALTER TABLE post_links ADD COLUMN description TEXT`,
    `ALTER TABLE post_links ADD COLUMN image TEXT`,
    `CREATE TRIGGER post_links_image_removed AFTER DELETE ON post_links WHEN OLD.image IS NOT NULL BEGIN
      UPDATE media SET uses = uses - 1 WHERE id = OLD.image; END`,
    `CREATE TRIGGER post_links_image_changed AFTER UPDATE OF image ON post_links WHEN OLD.image IS NOT NEW.image BEGIN
      UPDATE media SET uses = uses - 1 WHERE id = OLD.image; UPDATE media SET uses = uses + 1, attached = 1 WHERE id = NEW.image; END`,
    `CREATE TRIGGER version_post_links_changed AFTER UPDATE ON post_links BEGIN ${CHANGED}; END`,
  ],
  [
    // An admin page sign-in, and the link that starts it, belong to the network key that asked for
    // them, and end with it: when that device is signed out, or the FID gets a new owner. Sign-ins from
    // before have none, so they end once and the admin opens Manage Network again.
    `ALTER TABLE admin_links ADD COLUMN network_key TEXT`,
    `ALTER TABLE admin_sessions ADD COLUMN network_key TEXT`,
    // When the hourly job may try again a member whose ownership check failed, so a few that keep
    // failing don't hold up everyone else.
    `ALTER TABLE members ADD COLUMN check_after INTEGER NOT NULL DEFAULT 0`,
  ],
  [
    // Posts and replies together, newest first, for a feed that shows replies: read in order and stopped
    // at a page, where the feed's own index only reaches posts.
    `CREATE INDEX posts_newest ON posts (time DESC, hash DESC) WHERE deleted IS NULL`,
  ],
  [
    // A like keeps its post's author, so a member's activity reads likes on their posts by index, newest
    // first, stopping at a page, instead of every post they ever wrote. Likes already here get it from
    // their posts, and the trigger gives it to a like an older deploy writes, so a rollback leaves none out.
    `ALTER TABLE likes ADD COLUMN post_fid INTEGER`,
    `UPDATE likes SET post_fid = (SELECT p.fid FROM posts p WHERE p.hash = likes.post)`,
    `CREATE INDEX likes_by_post_fid ON likes (post_fid, time DESC, post DESC, fid)`,
    // A post's likes by time, so finding its newest like is a seek, however many it has.
    `CREATE INDEX likes_by_post_and_time ON likes (post, time, fid)`,
    `CREATE TRIGGER likes_post_fid AFTER INSERT ON likes WHEN NEW.post_fid IS NULL
      BEGIN UPDATE likes SET post_fid = (SELECT fid FROM posts WHERE hash = NEW.post) WHERE post = NEW.post AND fid = NEW.fid; END`,
  ],
  [
    // Where each device hears from this network, by its network key, which it goes with: the relay and
    // handle its notes go to, the key they're sealed with, and what it wants to hear. level is "all",
    // "replies", or "off"; requests and reports are the admin's own switches. post_hour, post_count, and
    // post_fids are the new posts it heard of in the latest hour, and three of their authors, for one
    // notification that updates in place. A new hour starts them again.
    `CREATE TABLE push_targets (
      network_key TEXT PRIMARY KEY, fid INTEGER NOT NULL, relay TEXT NOT NULL, handle TEXT NOT NULL, key TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'all', requests INTEGER NOT NULL DEFAULT 1, reports INTEGER NOT NULL DEFAULT 1, added INTEGER NOT NULL,
      post_hour INTEGER NOT NULL DEFAULT 0, post_count INTEGER NOT NULL DEFAULT 0, post_fids TEXT NOT NULL DEFAULT '[]')`,
    `CREATE INDEX push_targets_by_fid ON push_targets (fid)`,
    `CREATE INDEX push_targets_by_level ON push_targets (level, fid)`,
    `CREATE INDEX push_targets_by_handle ON push_targets (handle)`,
  ],
  [
    // Twice a day: a summary of unread new posts at 9 a.m. and 9 p.m. where each device is. A member's
    // seen is the time of the newest post they've had on screen, on any device, so reading anywhere
    // counts. Each device keeps its time zone, the last slot it was due at (a time, so devices in
    // different zones compare by one number), and the newest post its last summary counted, so a
    // summary only goes when something's new. A device here already starts from when it was added.
    `ALTER TABLE members ADD COLUMN seen INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE push_targets ADD COLUMN tz TEXT NOT NULL DEFAULT 'UTC'`,
    `ALTER TABLE push_targets ADD COLUMN digest_slot INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE push_targets ADD COLUMN digest_mark INTEGER NOT NULL DEFAULT 0`,
    `UPDATE push_targets SET digest_slot = added`,
    `CREATE INDEX push_targets_by_digest ON push_targets (level, tz, digest_slot)`,
  ],
  [
    // Invite links from the app: who an invite is for, as a name only the admin sees, or an account
    // only it lets in (its FID, and its username as of then, for the lists); and who used it last.
    `ALTER TABLE invites ADD COLUMN note TEXT`,
    `ALTER TABLE invites ADD COLUMN for_fid INTEGER`,
    `ALTER TABLE invites ADD COLUMN for_username TEXT`,
    `ALTER TABLE invites ADD COLUMN used_by INTEGER`,
  ],
  [
    // Replies to replies. root is the post a reply's conversation started from, null on a post; every
    // reply until now answered a post, so it's the parent. The trigger fills it in for a reply an older
    // Worker writes, after a rollback.
    `ALTER TABLE posts ADD COLUMN root TEXT`,
    `UPDATE posts SET root = parent WHERE parent IS NOT NULL`,
    `CREATE INDEX posts_by_root ON posts (root, time DESC, hash DESC) WHERE root IS NOT NULL`,
    `CREATE TRIGGER posts_root AFTER INSERT ON posts WHEN NEW.parent IS NOT NULL AND NEW.root IS NULL
      BEGIN UPDATE posts SET root = COALESCE((SELECT root FROM posts WHERE hash = NEW.parent), NEW.parent) WHERE hash = NEW.hash; END`,
    // The feed, one conversation an item, goes by active: on a post, the time of the newest post in its
    // conversation, its own or a reply's; null on a reply. Triggers keep it, whichever Worker writes.
    `ALTER TABLE posts ADD COLUMN active INTEGER`,
    `UPDATE posts SET active = MAX(time, COALESCE((SELECT MAX(r.time) FROM posts r WHERE r.root = posts.hash), 0)) WHERE parent IS NULL`,
    `CREATE INDEX posts_by_active ON posts (active DESC, hash DESC) WHERE parent IS NULL`,
    `CREATE TRIGGER posts_active_post AFTER INSERT ON posts WHEN NEW.parent IS NULL
      BEGIN UPDATE posts SET active = NEW.time WHERE hash = NEW.hash; END`,
    `CREATE TRIGGER posts_active_reply AFTER INSERT ON posts WHEN NEW.parent IS NOT NULL
      BEGIN UPDATE posts SET active = MAX(COALESCE(active, 0), NEW.time)
        WHERE hash = COALESCE(NEW.root, (SELECT root FROM posts WHERE hash = NEW.parent), NEW.parent); END`,
    `CREATE TRIGGER posts_active_removed AFTER DELETE ON posts WHEN OLD.root IS NOT NULL
      BEGIN UPDATE posts SET active = MAX(time, COALESCE((SELECT MAX(r.time) FROM posts r WHERE r.root = OLD.root), 0)) WHERE hash = OLD.root; END`,
    // A reply with replies now leaves a placeholder too. When a placeholder's last reply goes, the
    // trigger takes the placeholder and counts it out of its own parent. SQLite won't run the trigger
    // inside itself, so a placeholder left with none under it that way goes in deletionStatements' sweep.
    `DROP TRIGGER posts_reply_removed`,
    `CREATE TRIGGER posts_reply_removed AFTER DELETE ON posts WHEN OLD.parent IS NOT NULL
      BEGIN UPDATE posts SET reply_count = reply_count - 1 WHERE hash = OLD.parent;
      UPDATE posts SET reply_count = reply_count - 1
        WHERE hash = (SELECT parent FROM posts WHERE hash = OLD.parent AND deleted IS NOT NULL AND reply_count = 0);
      DELETE FROM posts WHERE hash = OLD.parent AND deleted IS NOT NULL AND reply_count = 0; END`,
    `CREATE INDEX posts_empty_placeholders ON posts (hash) WHERE deleted IS NOT NULL AND reply_count = 0`,
  ],
  [
    // The approval of each network key that signed a post, for apps checking a post back to its
    // author's custody address (GET /keys/{key}). network_keys keeps an account's newest 10, so a key
    // that posted is copied here with its first post, and stays while its author is a member.
    `CREATE TABLE key_approvals (
      key TEXT PRIMARY KEY, fid INTEGER NOT NULL, device_key TEXT NOT NULL, issued INTEGER NOT NULL, signature TEXT NOT NULL)`,
    `CREATE INDEX key_approvals_by_fid ON key_approvals (fid)`,
    // Which keys signed the posts already here isn't in a column, so every member's kept key is copied.
    `INSERT INTO key_approvals (key, fid, device_key, issued, signature)
      SELECT key, fid, device_key, issued, signature FROM network_keys WHERE fid IN (SELECT fid FROM members)`,
  ],
  [
    // The server no longer reads links' pages: each post's previews come from its author's app. Every
    // preview it read moves onto the posts that have its link and no preview of their own, so nothing
    // shown changes, and link_previews empties. The triggers on both keep each picture's count right
    // on the way: one use per post now, instead of one for the link. The empty table and its triggers
    // stay for one release, so a rollback to a Worker that still reads it works.
    `UPDATE post_links SET
      title = (SELECT title FROM link_previews WHERE url = post_links.url),
      description = (SELECT description FROM link_previews WHERE url = post_links.url),
      image = (SELECT image FROM link_previews WHERE url = post_links.url)
      WHERE title IS NULL AND description IS NULL AND image IS NULL AND url IN (SELECT url FROM link_previews)`,
    `DELETE FROM link_previews`,
  ],
  [
    // What's left of the server reading links, emptied by the migration before, and indexes no query
    // reads, each a row written with every insert. The trigger goes first: it deletes from
    // link_previews, and SQLite only drops a table's own triggers with it.
    `DROP TRIGGER post_links_removed`,
    `DROP TABLE link_previews`,
    `DROP INDEX post_links_by_url`,
    `DROP INDEX post_media_by_media`,
    `DROP INDEX members_by_avatar_media`,
    `DROP INDEX members_by_farcaster_media`,
    // posts_empty_placeholders took its place (deletion.ts).
    `DROP INDEX posts_placeholders`,
  ],
  [
    // Feeds show who joined from here on (joinsFor in posts.ts), so a network doesn't fill with the
    // joins of everyone already in it. A new network has nobody yet, so every join shows.
    `INSERT OR IGNORE INTO settings (key, value) SELECT 'joins_after', CAST(COALESCE(MAX(joined), 0) AS TEXT) FROM members`,
    // Each feed read looks up only the joins since then, not every member. One entry a join, which is rare.
    `CREATE INDEX members_by_joined ON members (joined)`,
  ],
  [
    // Who quoted whose post, by a quote or by a link to a post here, so a member's activity reads quotes
    // of their posts by index, newest first. A row goes with either post (deletion.ts). Quoting yourself
    // has none. Filled from the posts already here; nothing else changes.
    `CREATE TABLE quotes (
      post TEXT NOT NULL, quoted TEXT NOT NULL, quoted_fid INTEGER NOT NULL, author INTEGER NOT NULL, time INTEGER NOT NULL,
      PRIMARY KEY (post, quoted))`,
    `CREATE INDEX quotes_by_quoted_fid ON quotes (quoted_fid, time DESC, post DESC)`,
    `CREATE INDEX quotes_by_quoted ON quotes (quoted)`,
    `INSERT OR IGNORE INTO quotes (post, quoted, quoted_fid, author, time)
      SELECT p.hash, q.hash, q.fid, p.fid, p.time FROM posts p, json_each(p.embeds) j
        JOIN posts q ON q.hash = CASE json_extract(j.value, '$.kind') WHEN 'post' THEN json_extract(j.value, '$.hash') WHEN 'link' THEN ${LINKED_POST} END
      WHERE p.deleted IS NULL AND q.deleted IS NULL AND q.fid != p.fid`,
  ],
  [
    // Feedback (feedback.ts): a copy of each post that said @feedback, with the posts above it and the
    // posts they quote, as JSON in conversation, kept until an admin deletes it, past the post itself.
    // status is new, done, or wont; tag is bug, idea, other, or null.
    `CREATE TABLE feedback (
      post TEXT PRIMARY KEY, fid INTEGER NOT NULL, time INTEGER NOT NULL, saved INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'new', tag TEXT, note TEXT NOT NULL DEFAULT '', closed INTEGER, conversation TEXT NOT NULL)`,
    `CREATE INDEX feedback_by_saved ON feedback (saved DESC)`,
    `CREATE INDEX feedback_by_fid ON feedback (fid, saved)`,
    // A copy's pictures, each counted as a use like a post's, so the cleanup keeps them while the copy is kept.
    `CREATE TABLE feedback_media (feedback TEXT NOT NULL, media TEXT NOT NULL, PRIMARY KEY (feedback, media))`,
    `CREATE TRIGGER feedback_media_added AFTER INSERT ON feedback_media BEGIN UPDATE media SET uses = uses + 1, attached = 1 WHERE id = NEW.media; END`,
    `CREATE TRIGGER feedback_media_removed AFTER DELETE ON feedback_media BEGIN UPDATE media SET uses = uses - 1 WHERE id = OLD.media; END`,
    `CREATE TRIGGER feedback_removed AFTER DELETE ON feedback BEGIN DELETE FROM feedback_media WHERE feedback = OLD.post; END`,
  ],
  [
    // Stories (docs/NETWORK.md, Stories): posts marked as one, live for a day, kept out of feeds,
    // threads, and summaries. Only a network with STORIES=on takes them; elsewhere every row keeps 0.
    `ALTER TABLE posts ADD COLUMN story INTEGER NOT NULL DEFAULT 0`,
    // GET /stories reads live stories by time, and the hourly job finds ended ones the same way.
    `CREATE INDEX posts_live_stories ON posts (time, hash) WHERE story = 1 AND deleted IS NULL`,
    // Who watched each story, for its author's Seen by and each viewer's rings. They go with the story
    // and with the member (deletion.ts). Not a change feeds show, so no version trigger.
    `CREATE TABLE story_views (post TEXT NOT NULL, fid INTEGER NOT NULL, time INTEGER NOT NULL, PRIMARY KEY (post, fid))`,
    `CREATE INDEX story_views_by_fid ON story_views (fid, time)`,
  ],
  [
    // The name a device gave a network key it approved for a browser, such as "Chrome on Mac"
    // (docs/NETWORK.md, Browsers). Null for an app's own key. Adds a column; nothing else changes.
    `ALTER TABLE network_keys ADD COLUMN label TEXT`,
  ],
  [
    // Errors the apps showed (errors.ts), one line each, for the admin pages' Errors tab and the admin's
    // Activity. Kept until the admin deletes them, at most the newest 1,000, past the member leaving.
    `CREATE TABLE app_errors (
      id INTEGER PRIMARY KEY, fid INTEGER NOT NULL, time INTEGER NOT NULL, app TEXT NOT NULL DEFAULT '',
      request TEXT NOT NULL DEFAULT '', status INTEGER, message TEXT NOT NULL)`,
    `CREATE INDEX app_errors_by_fid ON app_errors (fid, time)`,
    // The admin's Activity shows errors and feedback copies, so its ETag moves with them. A counter of its
    // own, so members' feeds aren't read again for them. Even to odd only, as the version moves: the
    // admin's read moves it on to even (versionTag), so deleting 500 at once writes it once.
    `INSERT OR IGNORE INTO settings (key, value) VALUES ('inbox', '0')`,
    ...[
      ["errors_added", "AFTER INSERT ON app_errors"], ["errors_removed", "AFTER DELETE ON app_errors"],
      ["feedback_added", "AFTER INSERT ON feedback"], ["feedback_removed", "AFTER DELETE ON feedback"],
    ].map(([name, when]) => `CREATE TRIGGER inbox_${name} ${when} BEGIN
      UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'inbox' AND CAST(value AS INTEGER) % 2 = 0; END`),
  ],
  // A feedback copy keeps the post that said @feedback, which its author sent the admin, but the posts
  // above it and the ones it quotes are other members': when one goes, by its author, retention, their
  // leaving, or Delete all, it goes from every copy too, and its pictures with it, unless the copy's
  // other posts show them. feedback_posts lists which copies hold which of those posts, so a delete
  // that isn't in any copy costs one indexed read. A post becoming a placeholder counts once; deleting
  // the placeholder later finds nothing left.
  [
    `CREATE TABLE feedback_posts (post TEXT NOT NULL, feedback TEXT NOT NULL, PRIMARY KEY (post, feedback))`,
    `CREATE INDEX feedback_posts_by_feedback ON feedback_posts (feedback)`,
    `INSERT OR IGNORE INTO feedback_posts (post, feedback) SELECT json_extract(e.value, '$.hash'), f.post FROM feedback f, json_each(f.conversation) e
      WHERE json_extract(e.value, '$.depth') != 0 AND NOT json_extract(e.value, '$.gone')`,
    `CREATE TRIGGER feedback_posts_added AFTER INSERT ON feedback BEGIN
      INSERT OR IGNORE INTO feedback_posts (post, feedback) SELECT json_extract(e.value, '$.hash'), NEW.post FROM json_each(NEW.conversation) e
        WHERE json_extract(e.value, '$.depth') != 0 AND NOT json_extract(e.value, '$.gone'); END`,
    `CREATE TRIGGER feedback_posts_removed AFTER DELETE ON feedback BEGIN DELETE FROM feedback_posts WHERE feedback = OLD.post; END`,
    ...[
      ["feedback_post_deleted", "AFTER UPDATE OF deleted ON posts WHEN OLD.deleted IS NULL AND NEW.deleted IS NOT NULL"],
      ["feedback_post_removed", "AFTER DELETE ON posts WHEN OLD.deleted IS NULL"],
    ].map(([name, when]) => `CREATE TRIGGER ${name} ${when} AND EXISTS (SELECT 1 FROM feedback_posts WHERE post = OLD.hash) BEGIN
      DELETE FROM feedback_media WHERE rowid IN (
        SELECT m.rowid FROM feedback_posts c JOIN feedback f ON f.post = c.feedback, json_each(f.conversation) e, json_each(e.value, '$.pictures') p
          JOIN feedback_media m ON m.feedback = f.post AND m.media = p.value
        WHERE c.post = OLD.hash AND json_extract(e.value, '$.hash') = OLD.hash AND json_extract(e.value, '$.depth') != 0
          AND NOT EXISTS (SELECT 1 FROM json_each(f.conversation) o, json_each(o.value, '$.pictures') q
            WHERE q.value = p.value AND NOT (json_extract(o.value, '$.hash') = OLD.hash AND json_extract(o.value, '$.depth') != 0)));
      UPDATE feedback SET conversation = (
        SELECT json_group_array(json(CASE WHEN json_extract(e.value, '$.hash') = OLD.hash AND json_extract(e.value, '$.depth') != 0
          THEN json_set(e.value, '$.text', '', '$.pictures', json('[]'), '$.links', json('[]'), '$.gone', json('true')) ELSE e.value END))
        FROM json_each(feedback.conversation) e)
      WHERE post IN (SELECT feedback FROM feedback_posts WHERE post = OLD.hash);
      DELETE FROM feedback_posts WHERE post = OLD.hash; END`),
  ],
  [
    // Feedback replies (feedback.ts, replyToFeedback): the admin's one reply under a copy's post, posted
    // as FEEDBACK_FID, kept here by its hash so a second is refused. Old versions never name it.
    `ALTER TABLE feedback ADD COLUMN reply TEXT`,
    // FEEDBACK_FID's posts under each post, so a read for an app that can't show them counts them out
    // of `replies` with one probe a post. Only those posts are in it.
    `CREATE INDEX posts_from_feedback ON posts (parent) WHERE fid = 0`,
  ],
  [
    // The cap on notes about new posts (push.ts, withinCap): how many a device set to twice a day has
    // been sent on cap_day, a day on its own clock.
    `ALTER TABLE push_targets ADD COLUMN cap_day INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE push_targets ADD COLUMN cap_count INTEGER NOT NULL DEFAULT 0`,
  ],
  [
    // Each read's tag follows only what it shows (store.ts, versionTag). Until November 28, 2026 any post
    // or like moved everyone's feed, Activity, and stories at once, so on a busy day nearly every check
    // was read in full, and one network's admin ran out of daily reads in a few hours.
    //
    // Stories move `stories`, not the version: no feed or thread shows them.
    `DROP TRIGGER version_posts_added`,
    `DROP TRIGGER version_posts_changed`,
    `DROP TRIGGER version_posts_removed`,
    `CREATE TRIGGER version_posts_added AFTER INSERT ON posts WHEN NEW.story = 0 BEGIN ${CHANGED}; END`,
    `CREATE TRIGGER version_posts_changed AFTER UPDATE ON posts WHEN NEW.story = 0 BEGIN ${CHANGED}; END`,
    `CREATE TRIGGER version_posts_removed AFTER DELETE ON posts WHEN OLD.story = 0 BEGIN ${CHANGED}; END`,
    `CREATE TRIGGER stories_posts_added AFTER INSERT ON posts WHEN NEW.story = 1 BEGIN ${moved("stories")}; END`,
    `CREATE TRIGGER stories_posts_changed AFTER UPDATE ON posts WHEN NEW.story = 1 BEGIN ${moved("stories")}; END`,
    `CREATE TRIGGER stories_posts_removed AFTER DELETE ON posts WHEN OLD.story = 1 BEGIN ${moved("stories")}; END`,
    // Names, pictures, joins, and leaving, for Activity and stories. The version still moves with them too.
    ...[
      ["people_added", "AFTER INSERT ON members"], ["people_removed", "AFTER DELETE ON members"],
      ["people_changed", `AFTER UPDATE OF username, display_name, avatar_media, farcaster_media ON members WHEN OLD.username IS NOT NEW.username
        OR OLD.display_name IS NOT NEW.display_name OR OLD.avatar_media IS NOT NEW.avatar_media OR OLD.farcaster_media IS NOT NEW.farcaster_media`],
    ].map(([name, when]) => `CREATE TRIGGER ${name} ${when} BEGIN ${moved("people")}; END`),
    // Each member's own counts: `activity`, and `stories` for views of their stories. A row a member who
    // has read Activity or stories, made by that read; left when they go, so a rejoin carries on from it.
    `CREATE TABLE member_versions (fid INTEGER PRIMARY KEY, activity INTEGER NOT NULL DEFAULT 0, stories INTEGER NOT NULL DEFAULT 0)`,
    // A post's Activity moves for everyone it's listed for, and for its author, whose own likes and
    // replies show in it. A post that is only the context above a mention (its parent) can lag by up to
    // the hour the tag also carries. Story posts too: likes on stories are in Activity.
    `CREATE TRIGGER activity_posts_added AFTER INSERT ON posts BEGIN ${activityOf("IN (NEW.fid, NEW.parent_fid)")}; END`,
    `CREATE TRIGGER activity_posts_changed AFTER UPDATE ON posts BEGIN ${activityOfPost("NEW.hash", "NEW.fid", "NEW.parent_fid")}; END`,
    `CREATE TRIGGER activity_posts_removed AFTER DELETE ON posts BEGIN ${activityOfPost("OLD.hash", "OLD.fid", "OLD.parent_fid")}; END`,
    `CREATE TRIGGER activity_mentions_added AFTER INSERT ON mentions BEGIN ${activityOf("= NEW.fid")}; END`,
    `CREATE TRIGGER activity_mentions_removed AFTER DELETE ON mentions BEGIN ${activityOf("= OLD.fid")}; END`,
    `CREATE TRIGGER activity_quotes_added AFTER INSERT ON quotes BEGIN ${activityOf("= NEW.quoted_fid")}; END`,
    `CREATE TRIGGER activity_quotes_removed AFTER DELETE ON quotes BEGIN ${activityOf("= OLD.quoted_fid")}; END`,
    // The liker, whose Activity marks what they liked; the liked post's own count moves its post's Activity.
    `CREATE TRIGGER activity_likes_added AFTER INSERT ON likes BEGIN ${activityOf("= NEW.fid")}; END`,
    `CREATE TRIGGER activity_likes_removed AFTER DELETE ON likes BEGIN ${activityOf("= OLD.fid")}; END`,
    `CREATE TRIGGER activity_previews_changed AFTER UPDATE ON post_links BEGIN
      ${activityOfPost("NEW.post", "(SELECT fid FROM posts WHERE hash = NEW.post)", "(SELECT parent_fid FROM posts WHERE hash = NEW.post)")}; END`,
    // Someone watching a story moves its author's count, for the views on their own.
    `CREATE TRIGGER stories_views_added AFTER INSERT ON story_views BEGIN
      UPDATE member_versions SET stories = stories + 1 WHERE stories % 2 = 0 AND fid = (SELECT fid FROM posts WHERE hash = NEW.post); END`,
  ],
  [
    // Accounts the network keeps itself, with no Farcaster behind them (accounts.ts): `identity` is
    // "network", `custody` is empty, and the member number in `fid` counts up from 1,000,000,000,000,
    // far past any Farcaster ID, in `settings.next_member`.
    //
    // How a device key came to be trusted: "custody" for a Farcaster account's, which its custody
    // address signed; "invite", the device that opened a network account; "passkey", a device its
    // owner let in with one; "admin", one a welcome-back link let in.
    `ALTER TABLE device_keys ADD COLUMN how TEXT NOT NULL DEFAULT 'custody'`,
    // A username is one network account's whatever its case. Farcaster's follow the fname server, which
    // can hand one from a member to another between two daily checks, so those aren't held to it.
    `CREATE UNIQUE INDEX members_by_own_username ON members (username COLLATE NOCASE) WHERE identity = 'network'`,
    // Whether a name is taken, by anyone, without reading every member.
    `CREATE INDEX members_by_username ON members (username COLLATE NOCASE)`,
    // A member's passkeys (passkeys.ts): the way onto a new device with no phrase and no mail. `id` is
    // the credential's ID and `public_key` its P-256 key, both as the browser gave them, base64url and
    // hex. `synced` is whether it said it had been copied to the person's other devices.
    `CREATE TABLE passkeys (
      id TEXT PRIMARY KEY, fid INTEGER NOT NULL, public_key TEXT NOT NULL, sign_count INTEGER NOT NULL DEFAULT 0,
      synced INTEGER NOT NULL DEFAULT 0, label TEXT, added INTEGER NOT NULL, used INTEGER)`,
    `CREATE INDEX passkeys_by_fid ON passkeys (fid)`,
    // A welcome-back link the admin made for a member (welcomeback.ts): `code` is the SHA-256 of the
    // link's code, so the database alone lets nobody in. One a member; gone once it's used.
    `CREATE TABLE welcome_back (code TEXT PRIMARY KEY, fid INTEGER NOT NULL, by INTEGER, created INTEGER NOT NULL, expires INTEGER NOT NULL)`,
    `CREATE INDEX welcome_back_by_fid ON welcome_back (fid)`,
  ],
  [
    // What a device the network took itself calls its key, such as "Chrome on Mac": a browser that joined
    // by invite or signed in with a passkey. Shown to its member, who can end it from another device.
    // Not `label`, which marks a browser a phone signed in by a scan and limits what its session may do.
    `ALTER TABLE network_keys ADD COLUMN name TEXT`,
  ],
  [
    // Each post's newest non-self like time, so Activity with likes reads liked posts straight from posts
    // in order instead of scanning likes with a correlated subquery per row.
    `ALTER TABLE posts ADD COLUMN last_like_time INTEGER`,
    `UPDATE posts SET last_like_time = (SELECT MAX(l.time) FROM likes l WHERE l.post = posts.hash AND l.fid != posts.fid)`,
    `CREATE INDEX posts_by_fid_last_like ON posts (fid, last_like_time DESC, hash DESC) WHERE last_like_time IS NOT NULL AND deleted IS NULL`,
    `DROP TRIGGER likes_added`,
    `DROP TRIGGER likes_removed`,
    `CREATE TRIGGER likes_added AFTER INSERT ON likes BEGIN
      UPDATE posts SET like_count = like_count + 1,
        last_like_time = CASE WHEN NEW.fid != fid AND (last_like_time IS NULL OR NEW.time > last_like_time) THEN NEW.time ELSE last_like_time END
        WHERE hash = NEW.post; END`,
    `CREATE TRIGGER likes_removed AFTER DELETE ON likes BEGIN
      UPDATE posts SET like_count = like_count - 1,
        last_like_time = CASE WHEN OLD.fid != fid AND OLD.time >= COALESCE(last_like_time, 0)
          THEN (SELECT l.time FROM likes l WHERE l.post = OLD.post AND l.fid != posts.fid ORDER BY l.time DESC LIMIT 1)
          ELSE last_like_time END
        WHERE hash = OLD.post; END`,
    // Missing indexes for muted conversation branches, live story cap per author, hourly expiry, and feedback status.
    `CREATE INDEX posts_by_fid_and_root ON posts (fid, root, hash) WHERE root IS NOT NULL`,
    `CREATE INDEX posts_live_stories_by_fid ON posts (fid, time) WHERE story = 1 AND deleted IS NULL`,
    `CREATE INDEX daily_counts_by_day ON daily_counts (day, kind)`,
    `CREATE INDEX sessions_by_expires ON sessions (expires)`,
    `CREATE INDEX feedback_by_status_saved ON feedback (status, saved DESC)`,
    // Guard post triggers so binding active on insert, text-only embeds, and active/last_like_time-only updates skip extra work.
    `DROP TRIGGER posts_active_post`,
    `CREATE TRIGGER posts_active_post AFTER INSERT ON posts WHEN NEW.parent IS NULL AND NEW.active IS NULL
      BEGIN UPDATE posts SET active = NEW.time WHERE hash = NEW.hash; END`,
    `DROP TRIGGER posts_embeds_added`,
    `CREATE TRIGGER posts_embeds_added AFTER INSERT ON posts WHEN NEW.embeds != '[]' BEGIN
      INSERT OR IGNORE INTO post_media (post, media) SELECT NEW.hash, json_extract(value, '$.id') FROM json_each(NEW.embeds) WHERE json_extract(value, '$.kind') = 'image';
      INSERT OR IGNORE INTO post_links (post, url) SELECT NEW.hash, json_extract(value, '$.url') FROM json_each(NEW.embeds) WHERE json_extract(value, '$.kind') = 'link'; END`,
    `DROP TRIGGER activity_posts_changed`,
    `CREATE TRIGGER activity_posts_changed AFTER UPDATE OF deleted, text, embeds, like_count, reply_count ON posts
      WHEN OLD.deleted IS NOT NEW.deleted OR OLD.text IS NOT NEW.text OR OLD.embeds IS NOT NEW.embeds
        OR OLD.like_count IS NOT NEW.like_count OR OLD.reply_count IS NOT NEW.reply_count
      BEGIN ${activityOfPost("NEW.hash", "NEW.fid", "NEW.parent_fid")}; END`,
    // GET /members also shows bio and role, so people's ETag moves when either changes.
    `DROP TRIGGER people_changed`,
    `CREATE TRIGGER people_changed AFTER UPDATE OF username, display_name, bio, role, avatar_media, farcaster_media ON members
      WHEN OLD.username IS NOT NEW.username OR OLD.display_name IS NOT NEW.display_name
        OR OLD.bio IS NOT NEW.bio OR OLD.role IS NOT NEW.role
        OR OLD.avatar_media IS NOT NEW.avatar_media OR OLD.farcaster_media IS NOT NEW.farcaster_media
      BEGIN ${moved("people")}; END`,
  ],
  [
    // 37's index cost a write on every daily count and barely helped: the hourly delete still walks the
    // 30 days of reads it keeps.
    `DROP INDEX daily_counts_by_day`,
    // Bios and roles move `profiles`, which only GET /members follows, so Activity and stories, which show
    // neither, keep their tags. 37 had them move `people`, and the server undid that in memory, per isolate.
    `DROP TRIGGER people_changed`,
    `CREATE TRIGGER people_changed AFTER UPDATE OF username, display_name, avatar_media, farcaster_media ON members
      WHEN OLD.username IS NOT NEW.username OR OLD.display_name IS NOT NEW.display_name
        OR OLD.avatar_media IS NOT NEW.avatar_media OR OLD.farcaster_media IS NOT NEW.farcaster_media
      BEGIN ${moved("people")}; END`,
    `INSERT OR IGNORE INTO settings (key, value) VALUES ('profiles', '0')`,
    `CREATE TRIGGER profiles_changed AFTER UPDATE OF bio, role ON members
      WHEN OLD.bio IS NOT NEW.bio OR OLD.role IS NOT NEW.role
      BEGIN ${moved("profiles")}; END`,
  ],
  [
    // A reply to a story (docs/NETWORK.md, Stories): a post whose signed message quotes a live story. The
    // story's hash and author are kept on the post, outside its embeds, so the reply outlives the story
    // with only its mark. Its author hears of it in Activity, read newest first by posts_story_replies.
    `ALTER TABLE posts ADD COLUMN story_reply TEXT`,
    `ALTER TABLE posts ADD COLUMN story_reply_fid INTEGER`,
    `CREATE INDEX posts_story_replies ON posts (story_reply_fid, time DESC, hash DESC) WHERE story_reply_fid IS NOT NULL AND deleted IS NULL`,
    // The story's author's Activity moves when a reply comes, changes, or goes, as a post's author's does.
    `DROP TRIGGER activity_posts_added`,
    `CREATE TRIGGER activity_posts_added AFTER INSERT ON posts BEGIN ${activityOf("IN (NEW.fid, NEW.parent_fid, NEW.story_reply_fid)")}; END`,
    `DROP TRIGGER activity_posts_changed`,
    `CREATE TRIGGER activity_posts_changed AFTER UPDATE OF deleted, text, embeds, like_count, reply_count ON posts
      WHEN OLD.deleted IS NOT NEW.deleted OR OLD.text IS NOT NEW.text OR OLD.embeds IS NOT NEW.embeds
        OR OLD.like_count IS NOT NEW.like_count OR OLD.reply_count IS NOT NEW.reply_count
      BEGIN ${activityOfPost("NEW.hash", "NEW.fid", "NEW.parent_fid")}; ${activityOf("= NEW.story_reply_fid")}; END`,
    `DROP TRIGGER activity_posts_removed`,
    `CREATE TRIGGER activity_posts_removed AFTER DELETE ON posts BEGIN ${activityOfPost("OLD.hash", "OLD.fid", "OLD.parent_fid")}; ${activityOf("= OLD.story_reply_fid")}; END`,
  ],
  [
    // Which app a session's device last said it runs (appversion.ts, appOf): "iphone", "iphone-old" for an
    // iPhone build that doesn't know a network can leave Farcaster, or "mac". Null for the web app and
    // scripts. The admin pages' Members show who would be told to update once the network leaves.
    `ALTER TABLE sessions ADD COLUMN app TEXT`,
  ],
  [
    // A reply to a story goes when the story does, with every reply under it (docs/NETWORK.md, Stories;
    // the owner, November 30, 2026, after a member asked whether it did). `ends` is the story's time plus a
    // day (STORY_SECONDS), set when the reply goes in and copied to each reply in its conversation; the
    // hourly job deletes what has ended (stories.ts, expireStoryReplies), read by posts_ending.
    `ALTER TABLE posts ADD COLUMN ends INTEGER`,
    `CREATE INDEX posts_ending ON posts (ends) WHERE ends IS NOT NULL`,
    // Replies to stories still live end with them. Older ones, whose story has gone, stay as they were.
    `UPDATE posts SET ends = (SELECT s.time + 86400 FROM posts s WHERE s.hash = posts.story_reply AND s.story = 1 AND s.deleted IS NULL)
      WHERE story_reply IS NOT NULL`,
    `UPDATE posts SET ends = (SELECT r.ends FROM posts r WHERE r.hash = posts.root)
      WHERE root IN (SELECT hash FROM posts WHERE story_reply IS NOT NULL AND ends IS NOT NULL)`,
  ],
  [
    // The Lobby (lobby.ts): lines kept an hour, and who has the room open. Made on every network, used
    // only with LOBBY=on. Lines go with their member (deletion.ts, removalStatements).
    `CREATE TABLE lobby (id INTEGER PRIMARY KEY AUTOINCREMENT, fid INTEGER NOT NULL, time INTEGER NOT NULL, text TEXT NOT NULL)`,
    `CREATE INDEX lobby_by_time ON lobby (time)`,
    `CREATE INDEX lobby_by_fid ON lobby (fid)`,
    `CREATE TABLE lobby_here (fid INTEGER PRIMARY KEY, seen INTEGER NOT NULL)`,
    `CREATE INDEX lobby_here_by_seen ON lobby_here (seen)`,
  ],
  [
    // The admin, as `settings.admin_fid`, for a network an older deploy ran by ADMIN_FID, which this
    // server no longer reads (design/relaunch-plan.md, A6). That deploy stored "admin" as the role of
    // the member ADMIN_FID named when they joined, and nobody else's, so the newest such member is the
    // admin. A network claimed with ADMIN_CODE has `admin_fid` already, and keeps it. One whose ADMIN_FID
    // moved to someone who had already joined has no member stored as its admin now: it gets the old
    // one, and its operator sets `admin_fid` by hand.
    `INSERT OR IGNORE INTO settings (key, value)
      SELECT 'admin_fid', CAST(fid AS TEXT) FROM members WHERE role = 'admin' ORDER BY joined DESC, fid DESC LIMIT 1`,
  ],
  [
    // Leaving Farcaster, for any network still on it when this server first runs: it checks nothing
    // against Optimism any more, so a member who came with Farcaster has nothing behind them but this
    // network's word, as an account it keeps does. The same as the admin pages' Leave Farcaster did
    // until December 2026 (leaving.ts): the setting first, then the rows, the copy of each member's
    // Farcaster picture becoming the picture they chose. Nothing, not even the setting, on a network
    // with no member still on Farcaster: one that already left, or never had any.
    ...((still) => [
      `INSERT OR IGNORE INTO settings (key, value) SELECT 'left_farcaster', strftime('%s', 'now') WHERE ${still}`,
      `INSERT INTO admin_log (time, admin, action, detail)
        SELECT CAST(strftime('%s', 'now') AS INTEGER), NULL, 'left Farcaster', '{"by":"the server, as it moved off Farcaster"}' WHERE ${still}`,
      // Requests were Farcaster accounts asking in; invites are the way in now.
      `UPDATE join_requests SET status = 'refused' WHERE status = 'pending' AND ${still}`,
      `INSERT INTO settings (key, value) SELECT 'admit_follows', 'off' WHERE ${still} ON CONFLICT (key) DO UPDATE SET value = 'off'`,
      // A network account's name is its own whatever its case (members_by_own_username). Farcaster's
      // followed the fname server, which could hand one name between two members before the daily check
      // caught up. Leave Farcaster refused to go on then; here the member who had it first keeps it, and
      // the other shows by number until they choose another.
      `UPDATE members SET username = NULL WHERE identity = 'farcaster' AND username IS NOT NULL AND EXISTS (
        SELECT 1 FROM members other WHERE other.fid != members.fid AND other.username = members.username COLLATE NOCASE
          AND (other.identity = 'network' OR other.joined < members.joined OR (other.joined = members.joined AND other.fid < members.fid)))`,
      `UPDATE members SET avatar_media = farcaster_media WHERE identity = 'farcaster' AND avatar_media IS NULL AND farcaster_media IS NOT NULL`,
      `UPDATE members SET identity = 'network' WHERE identity = 'farcaster'`,
    ])("EXISTS (SELECT 1 FROM members WHERE identity = 'farcaster')"),
  ],
];
