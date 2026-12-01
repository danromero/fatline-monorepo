import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, test } from "node:test";
import { MIGRATIONS } from "../src/server/migrations.ts";

/**
 * The triggers that keep what uses what and move the feed version, on the real migrations in SQLite,
 * by writing rows the way any deploy might, old or new.
 */

let db: DatabaseSync;
const run = (sql: string, ...values: (string | number | null)[]) => db.prepare(sql).run(...values);
const one = <T>(sql: string, ...values: (string | number | null)[]) => db.prepare(sql).get(...values) as T;
const uses = (id: string) => ({ ...one<{ uses: number; attached: number }>("SELECT uses, attached FROM media WHERE id = ?", id) });
const version = () => Number(one<{ value: string } | undefined>("SELECT value FROM settings WHERE key = 'version'")?.value ?? 0);
/** What versionTag does before it reads the version. */
const read = () => run("UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'version' AND CAST(value AS INTEGER) % 2 = 1");

const image = (id: string, created = 1000) => run("INSERT INTO media (id, fid, kind, type, width, height, bytes, created) VALUES (?, 7, 'upload', 'image/png', 1, 1, 1, ?)", id, created);
const post = (hash: string, embeds: unknown[], parent: string | null = null) =>
  run("INSERT INTO posts (hash, fid, time, parent, text, mentions, embeds, received) VALUES (?, 7, 1000, ?, '', '[]', ?, 1000)", hash, parent, JSON.stringify(embeds));
const link = (url: string) => ({ kind: "link", url });
const picture = (id: string) => ({ kind: "image", id, url: `https://n.example/m/${id}` });

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const sql of MIGRATIONS.flat()) db.exec(sql);
  run("INSERT INTO members (fid, custody, joined, checked) VALUES (7, '0x', 1000, 1000)");
});

describe("what uses what", () => {
  test("a post's images and links follow it in, through a placeholder, and out", () => {
    image("a");
    post("p1", [picture("a"), link("https://x.example/")]);
    assert.deepEqual(uses("a"), { uses: 1, attached: 1 });
    assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM post_links WHERE post = 'p1'").n, 1);

    post("r1", [], "p1");
    run("UPDATE posts SET deleted = 1, embeds = '[]' WHERE hash = 'p1'");
    assert.deepEqual(uses("a"), { uses: 0, attached: 1 }, "a placeholder keeps nothing");
    assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM post_links").n, 0);
  });

  test("profile pictures count while a member points to them", () => {
    image("me");
    image("fc");
    run("UPDATE members SET avatar_media = 'me', farcaster_media = 'fc' WHERE fid = 7");
    assert.equal(uses("me").uses + uses("fc").uses, 2);
    run("UPDATE members SET avatar_media = NULL, checked = 2000 WHERE fid = 7");
    assert.equal(uses("me").uses, 0);
    run("DELETE FROM members WHERE fid = 7");
    assert.equal(uses("fc").uses, 0);
  });

  test("the cleanup reads only unused images: used ones at once, never-used ones after a day", () => {
    image("used", 5000);
    image("fresh", 5000);
    image("stale", 1000);
    image("kept", 1000);
    post("p1", [picture("used"), picture("kept")]);
    run("DELETE FROM post_media WHERE media = 'used'");
    const due = db.prepare(`SELECT id FROM media WHERE uses = 0 AND attached = 1
      UNION SELECT id FROM media WHERE uses = 0 AND attached = 0 AND created < ?1
      UNION SELECT id FROM media WHERE fid = ?2 AND uses = 0 LIMIT 200`).all(2000, null) as { id: string }[];
    assert.deepEqual(due.map((row) => row.id).sort(), ["stale", "used"]);
  });
});

describe("the feed version", () => {
  test("moves with a change after a read, once however many rows change", () => {
    read();
    const start = version();
    for (let index = 0; index < 50; index++) post(`p${index}`, []);
    assert.equal(version(), start + 1, "fifty posts before anyone reads move it once");
    read();
    const seen = version();
    assert.notEqual(seen, start);
    run("DELETE FROM posts");
    assert.equal(version(), seen + 1);
    read();
    assert.notEqual(version(), seen);
  });

  test("likes and replies move it through their post, and previews and names on their own", () => {
    post("p1", [link("https://x.example/")]);
    const moves = (change: () => void) => {
      read();
      const before = version();
      change();
      return version() !== before;
    };
    assert.ok(moves(() => run("INSERT INTO likes (post, fid, time, message) VALUES ('p1', 7, 1000, '')")));
    assert.ok(moves(() => run("DELETE FROM likes WHERE post = 'p1' AND fid = 7")), "and so does taking a like back");
    assert.ok(moves(() => post("r1", [], "p1")));
    assert.ok(moves(() => run("UPDATE post_links SET title = 'X' WHERE post = 'p1'")), "a preview its author's app sent");
    assert.ok(moves(() => run("UPDATE members SET username = 'new' WHERE fid = 7")));
    assert.ok(!moves(() => run("UPDATE members SET username = 'new', checked = 3000 WHERE fid = 7")), "the hourly check, with nothing new");
    assert.ok(!moves(() => run("INSERT INTO mutes (fid, muted) VALUES (7, 8)")), "mutes are in the viewer's own tag");
  });
});

describe("the migration that added them", () => {
  test("counts what uses each image already, and catches up rows an older deploy left", () => {
    db = new DatabaseSync(":memory:");
    const added = MIGRATIONS.findIndex((migration) => migration.some((sql) => sql.includes("ADD COLUMN uses")));
    for (const sql of MIGRATIONS.slice(0, added).flat()) db.exec(sql);
    run("INSERT INTO members (fid, custody, joined, checked, avatar_media) VALUES (7, '0x', 1000, 1000, 'me')");
    for (const id of ["me", "posted", "shot", "orphan"]) image(id);
    // Posted by a deploy that didn't write post_media or post_links.
    post("p1", [picture("posted"), link("https://x.example/")]);
    run("INSERT INTO link_previews (url, image, fetched) VALUES ('https://x.example/', 'shot', 1000), ('https://gone.example/', 'orphan', 1000)");
    run("INSERT INTO settings (key, value) VALUES ('version', '5'), ('posts_indexed', '900')");

    // Up to the migration that dropped link_previews, to see what this one did with it.
    const dropped = MIGRATIONS.findIndex((migration) => migration.includes("DROP TABLE link_previews"));
    for (const sql of MIGRATIONS.slice(added, dropped).flat()) db.exec(sql);
    assert.deepEqual([uses("me").uses, uses("posted").uses, uses("shot").uses, uses("orphan").uses], [1, 1, 1, 0]);
    assert.equal(one("SELECT 1 FROM link_previews"), undefined, "a preview no post has goes, and the rest move onto posts");
    for (const sql of MIGRATIONS.slice(dropped).flat()) db.exec(sql);
    assert.deepEqual([uses("me").uses, uses("posted").uses, uses("shot").uses], [1, 1, 1], "dropping the empty table changes no count");
    assert.equal(one("SELECT 1 FROM settings WHERE key = 'posts_indexed'"), undefined);
    // Later migrations may change posts too, which leaves it odd until the next read.
    read();
    assert.ok(version() % 2 === 0 && version() > 5, "every old tag stops matching");
  });
});

describe("the migration that moved previews onto posts", () => {
  test("gives each post with the link the preview the server read, keeps a post's own, and keeps each picture's count", () => {
    db = new DatabaseSync(":memory:");
    const moved = MIGRATIONS.findIndex((migration) => migration.includes("DELETE FROM link_previews"));
    for (const sql of MIGRATIONS.slice(0, moved).flat()) db.exec(sql);
    for (const id of ["shot", "mine"]) image(id);
    for (const hash of ["p1", "p2", "p3"]) post(hash, [link("https://x.example/")]);
    post("p4", [link("https://other.example/")]);
    run("UPDATE post_links SET title = 'Mine', image = 'mine' WHERE post = 'p3'");
    run("INSERT INTO link_previews (url, title, description, image, fetched) VALUES ('https://x.example/', 'X', 'About X', 'shot', 1000)");
    assert.equal(uses("shot").uses, 1);
    read();
    const before = version();

    for (const sql of MIGRATIONS.slice(moved).flat()) db.exec(sql);
    const rows = db.prepare("SELECT post, title, description, image FROM post_links ORDER BY post").all().map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      { post: "p1", title: "X", description: "About X", image: "shot" },
      { post: "p2", title: "X", description: "About X", image: "shot" },
      { post: "p3", title: "Mine", description: null, image: "mine" },
      { post: "p4", title: null, description: null, image: null },
    ]);
    assert.equal(one("SELECT 1 FROM sqlite_master WHERE name = 'link_previews'"), undefined, "and the empty table goes after");
    assert.deepEqual([uses("shot").uses, uses("mine").uses], [2, 1]);
    assert.ok(version() > before, "every old tag stops matching");

    // Each post going takes its use, and the last lets the picture go.
    run("DELETE FROM posts WHERE hash = 'p1'");
    assert.equal(uses("shot").uses, 1);
    run("DELETE FROM posts WHERE hash = 'p2'");
    assert.deepEqual(uses("shot"), { uses: 0, attached: 1 });
  });
});

describe("a reply's root and a post's active time", () => {
  test("come from what's there for rows already here, and from triggers for rows an older deploy writes", () => {
    db = new DatabaseSync(":memory:");
    const added = MIGRATIONS.findIndex((migration) => migration.some((sql) => sql.includes("posts ADD COLUMN root")));
    for (const sql of MIGRATIONS.slice(0, added).flat()) db.exec(sql);
    const at = (hash: string, parent: string | null, time: number) =>
      run("INSERT INTO posts (hash, fid, time, parent, text, mentions, embeds, received) VALUES (?, 7, ?, ?, '', '[]', '[]', ?)", hash, time, parent, time);
    run("INSERT INTO members (fid, custody, joined, checked) VALUES (7, '0x', 1000, 1000)");
    at("p1", null, 1000);
    at("r1", "p1", 1010);

    for (const sql of MIGRATIONS.slice(added).flat()) db.exec(sql);
    const row = (hash: string) => one<{ root: string | null; active: number | null }>("SELECT root, active FROM posts WHERE hash = ?", hash);
    assert.deepEqual([row("r1").root, row("p1").active, row("p1").root], ["p1", 1010, null], "rows from before the migration");
    at("r2", "r1", 1020);
    assert.deepEqual([row("r2").root, row("r2").active, row("p1").active], ["p1", null, 1020], "a reply to a reply, written without its root");
    run("DELETE FROM posts WHERE hash = 'r2'");
    assert.equal(row("p1").active, 1010, "a deleted reply stops counting");
    at("p2", null, 1030);
    assert.deepEqual([row("p2").root, row("p2").active], [null, 1030], "a new post starts at its own time");
  });
});

describe("a like's post author", () => {
  test("comes from its post for likes already here, and for likes an older deploy writes", () => {
    db = new DatabaseSync(":memory:");
    const added = MIGRATIONS.findIndex((migration) => migration.some((sql) => sql.includes("likes ADD COLUMN post_fid")));
    for (const sql of MIGRATIONS.slice(0, added).flat()) db.exec(sql);
    run("INSERT INTO members (fid, custody, joined, checked) VALUES (7, '0x', 1000, 1000)");
    post("p1", []);
    run("INSERT INTO likes (post, fid, time, message) VALUES ('p1', 8, 1000, '')");

    for (const sql of MIGRATIONS.slice(added).flat()) db.exec(sql);
    const author = (fid: number) => one<{ post_fid: number | null }>("SELECT post_fid FROM likes WHERE post = 'p1' AND fid = ?", fid).post_fid;
    assert.equal(author(8), 7, "a like from before the migration");
    run("INSERT INTO likes (post, fid, time, message) VALUES ('p1', 9, 1000, '')");
    assert.equal(author(9), 7, "a like written without it");
    run("INSERT INTO likes (post, fid, time, message, post_fid) VALUES ('p1', 10, 1000, '', 7)");
    assert.equal(author(10), 7, "a like written with it");
  });
});

describe("the migration that starts showing joins", () => {
  const joinsAfter = () => one<{ value: string } | undefined>("SELECT value FROM settings WHERE key = 'joins_after'")?.value;
  const added = MIGRATIONS.findIndex((migration) => migration.some((sql) => sql.includes("'joins_after'")));

  test("shows only joins after the members a network had when it updated", () => {
    db = new DatabaseSync(":memory:");
    for (const sql of MIGRATIONS.slice(0, added).flat()) db.exec(sql);
    run("INSERT INTO members (fid, custody, joined, checked) VALUES (7, '0x', 1000, 1000), (8, '0x', 2500, 2500)");
    for (const sql of MIGRATIONS.slice(added).flat()) db.exec(sql);
    assert.equal(joinsAfter(), "2500");
  });

  test("shows every join on a network that's new", () => {
    db = new DatabaseSync(":memory:");
    for (const sql of MIGRATIONS.flat()) db.exec(sql);
    assert.equal(joinsAfter(), "0");
  });
});
