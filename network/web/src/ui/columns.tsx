import type { ActivityItem, BrowserNote, FatlineUpdate, FeedJoin } from "../../../src/protocol/api.ts";
import { useEffect, useRef, useState } from "preact/hooks";
import { addPasskey, changesPasskeys, endKey, passkeysHere, readyLastWayIn, leave, memberOf, mute, nameOf, ownKey, postHref, removePasskey, route, saveProfile, set, setPicture, state, tabHref } from "../app.ts";
import { aboveReply, activityLines, feedRows, firstPicture, peopleNames, postLine } from "../lib/feed.ts";
import type { ActivityLine } from "../lib/feed.ts";
import { activityWith, feedWith, threadWith } from "../lib/outbox.ts";
import { ago, day } from "../lib/time.ts";
import { SCAN_ONLY_LINE } from "../lib/names.ts";
import { browserKeys, browserTitle, onlyWayIn } from "../lib/ways.ts";
import { NAME, updateMeta, updateRow } from "../lib/updates.ts";
import { Avatar, FatlineIcon, Icon, Link, Mark, useApp } from "./bits.tsx";
import { Composer } from "./composer.tsx";
import { OpenedPost, Pictures, PostRow, Who } from "./posts.tsx";

function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, () => (
        <div class="sk" aria-hidden="true"><span class="av" /><div class="bars"><div class="bar short" /><div class="bar" /><div class="bar mid" /></div></div>
      ))}
    </div>
  );
}

/** Activity's lines newer than when it was last looked at: the New section, and the rail's count. */
function freshLines() {
  const { activity, pending, seenAt } = state;
  const lines = activity ? activityLines(activityWith(activity, pending), ownKey(), seenAt) : null;
  return { lines, fresh: lines?.filter((each) => each.at > seenAt) ?? [], earlier: lines?.filter((each) => each.at <= seenAt) ?? [] };
}

/**
 * Back to the top of the tab's column, as tapping the tab you're on does on the iPhone. Smooth, unless
 * the computer asks for less motion. Only one tab's column is drawn at a time.
 */
function toTop() {
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.querySelector("main.col > .scroll")?.scrollTo({ top: 0, behavior: still ? "instant" : "smooth" });
}

/**
 * The three tabs, and under them you: your name is where Settings is. Clicking the tab that's showing
 * goes back to its top; from a post or member open beside it, the first click closes that, as before.
 */
export function Rail() {
  const { network, members, path } = useApp();
  const { main } = route(path);
  const you = network?.you;
  const count = main === "activity" ? 0 : freshLines().fresh.length;
  return (
    <nav class="rail" aria-label={network?.name ?? "Fatline"}>
      <div class="rail-row">
        <Mark name={network?.name ?? ""} icon={network?.icon} />
        <span class="stack"><span class="name clip">{network?.name ?? ""}</span><span class="meta clip">{members.length ? `${members.length} members` : location.host}</span></span>
      </div>
      <Link class="nav" href="/" current={main === "home"} onHere={toTop}><span class="glyph"><Icon name="house" /></span>Home</Link>
      <Link class="nav" href="/activity" current={main === "activity"} onHere={toTop} label={count ? `Activity, ${count} new` : undefined}>
        <span class="glyph"><Icon name="tray" /></span><span class="grow">Activity</span>{count ? <span class="count" aria-hidden="true">{count > 99 ? "99+" : count}</span> : null}
      </Link>
      <Link class="nav" href="/members" current={main === "members"} onHere={toTop}><span class="glyph"><Icon name="people" /></span>Members</Link>
      <span class="grow" />
      {you ? (
        <Link class="rail-row you" href="/settings" current={main === "settings"} onHere={toTop} label={`${you.username}. Settings`}>
          <Avatar fid={you.fid} username={you.username} src={you.avatar} />
          <span class="stack"><span class="name clip">{you.username}</span><span class="meta clip">{you.displayName}</span></span>
          <Icon name="sliders" size={20} />
        </Link>
      ) : null}
    </nav>
  );
}

export function FeedColumn() {
  const { feed: read, offline, path, members, pending } = useApp();
  const feed = read ? feedWith(read, pending) : null;
  const picked = route(path).post;
  return (
    <main class="col">
      <header class="head"><h1 class="title">Home</h1>{offline ? <span class="pill" role="status">Offline</span> : null}</header>
      <div class="scroll">
        <Composer />
        {!feed ? (offline ? <p class="note meta">Nothing is kept on this computer yet. The feed shows once you're back online.</p> : <Skeleton />)
        : !feed.items.length ? (
          <div class="note lines2"><h2 class="strong">No posts yet</h2><p class="secondary">{members.length > 1 ? `${members.length} people are here.` : "Nobody else is here yet."} Say hello above, and it shows up for all of them.</p></div>
        ) : feedRows(feed).map((row) =>
          row.kind === "more" ? <Link class="more" href={`/p/${row.root.hash}`}>Show more</Link>
          : (
            <>
              <PostRow post={row.post} above={row.above} below={row.below} replyingTo={row.replyingTo} picked={row.post.hash === picked} />
              {row.last ? <div class="rule" /> : null}
            </>
          ),
        )}
        {offline && feed ? <p class="note meta">Showing what this computer kept.</p> : null}
      </div>
    </main>
  );
}

/** "sam", "ava and jules", "ava, jules, and 2 others". */
export const joinedNames = (names: string[]) => peopleNames(names.slice(0, 3), names.length);

const GLYPH = { reply: "reply", storyReply: "reply", mention: "at", quote: "quote", like: "heart" } as const;
const SAID = { reply: "replied", storyReply: "replied to your story", mention: "mentioned you", quote: "quoted your post" } as const;

/**
 * As on X and the iPhone: what happened as a glyph in the avatar's column, and the people's pictures,
 * the newest over the next, above one sentence. A like names its likers over your post's words, with
 * your post's first picture at the row's end. A reply, mention or quote shows their words and pictures
 * in full. Each picture opens its person; the rest of the row opens the post.
 */
function ActivityRow({ item }: { item: ActivityItem }) {
  const liked = item.kind === "like";
  const people = liked ? item.likers : [{ fid: item.post.fid, username: nameOf(item.post.fid) }];
  const words = postLine(item.post, location.host);
  const picture = liked ? firstPicture(item.post) : undefined;
  return (
    <>
      <article class="post plain happened">
        <span class="glyph"><Icon name={GLYPH[item.kind]} size={20} filled={item.kind !== "mention"} /></span>
        <div class="body">
          <div class="people">
            {people.map((person, index) => (
              <Who fid={person.fid} class="person" label={person.username} style={{ zIndex: people.length - index }}><Avatar fid={person.fid} username={person.username} size={32} /></Who>
            ))}
          </div>
          <Link class="cover" href={postHref(item.post.hash)}>
            <div class="line1"><span class="grow"><b class="strong">{liked ? peopleNames(item.likers.map((liker) => liker.username), item.count) : nameOf(item.post.fid)}</b> {liked ? `liked your ${item.post.parent ? "reply" : "post"}` : SAID[item.kind]}</span><span class="meta">{ago(liked ? item.time : item.post.time, state.now)}</span></div>
            {!words ? null : liked ? <span class="meta clip">{words}</span> : <p class="text">{words}</p>}
            {liked ? null : <Pictures post={item.post} still />}
          </Link>
        </div>
        {picture ? <span class="end-pic"><img src={picture.src} alt="" loading="lazy" decoding="async" /></span> : null}
      </article>
      <div class="rule" />
    </>
  );
}

/**
 * A browser one of this account's devices signed in: the line that tells someone who approved a
 * browser that isn't theirs. It opens Browsers, where Sign Out is.
 */
function BrowserRow({ note }: { note: BrowserNote }) {
  return (
    <>
      <Link class="post plain happened alone" href="/settings/browsers">
        <span class="glyph"><Icon name="laptop" size={20} /></span>
        <div class="body">
          <div class="line1"><span class="grow"><b class="strong">{note.label}</b> signed in</span><span class="meta">{ago(note.added, state.now)}</span></div>
          <span class="meta clip">{note.ended === null ? "Not you? Sign it out in Browsers." : `Signed out ${day(note.ended)}`}</span>
        </div>
      </Link>
      <div class="rule" />
    </>
  );
}

/**
 * Who joined: "sam joined", or "ava and jules joined" for joins with nothing between them, laid out as
 * the other rows are: a glyph, their pictures, and the sentence. Each picture opens its person; the
 * rest of the row opens the newest one in Members.
 */
function JoinRow({ joins }: { joins: FeedJoin[] }) {
  const newest = joins[0]!;
  const people = joins.slice(0, 3);
  return (
    <>
      <article class="post plain happened">
        <span class="glyph"><Icon name="person" size={20} filled /></span>
        <div class="body">
          <div class="people">
            {people.map((join, index) => (
              <Who fid={join.fid} class="person" label={join.username} style={{ zIndex: people.length - index }}><Avatar fid={join.fid} username={join.username} src={memberOf(join.fid)?.avatar ?? join.avatar} size={32} /></Who>
            ))}
          </div>
          <Link class="cover" href={`/members/${newest.fid}`}>
            <div class="line1"><span class="grow"><b class="strong">{joinedNames(joins.map((join) => join.username))}</b> joined</span><span class="meta">{ago(newest.time, state.now)}</span></div>
          </Link>
        </div>
      </article>
      <div class="rule" />
    </>
  );
}

const line = (each: ActivityLine) =>
  "browser" in each ? <BrowserRow note={each.browser} /> : "joins" in each ? <JoinRow joins={each.joins} /> : <ActivityRow item={each.item} />;

/**
 * An update's words with each @username in bold. In What's New, a member of this network's name opens
 * their page; Activity's row is one link already, so there it's bold alone.
 */
function UpdateText({ text, links = false }: { text: string; links?: boolean }) {
  return (
    <>
      {text.split(NAME).map((part, index) => {
        if (index % 2 === 0) return part;
        const username = part.slice(1).toLowerCase();
        const member = links ? state.members.find((each) => each.username.toLowerCase() === username) : undefined;
        return member ? <Link class="strong" href={`/members/${member.fid}`}>{part}</Link> : <b class="strong">{part}</b>;
      })}
    </>
  );
}

/**
 * What's new in the Fatline apps, as one row on one line however many (App3Activity on the Inbox and
 * Ship canvas, November 30, 2026): the app's icon where avatars sit, "What’s new:" and the newest
 * unread update's headline in bold, cut short before a chevron. Once read, the newest's, at its time
 * among the rest. No time and no line: What's New, which it opens beside Activity, has the whole note.
 */
function UpdatesRow({ newest, picked }: { newest: FatlineUpdate; picked: boolean }) {
  const { lead, headline } = updateRow(newest);
  return (
    <>
      <Link class="update-row" href="/activity/updates" current={picked}>
        <FatlineIcon />
        <span class="grow clip">{lead}<b class="strong">{headline}</b></span>
        <Icon name="next" size={16} bold />
      </Link>
      <div class="rule" />
    </>
  );
}

/** The updates posted since Activity or What's New was last looked at, and every update. */
function freshUpdates() {
  const all = state.updates ?? [];
  return { all, unread: all.filter((update) => update.posted > state.updatesSeenAt) };
}

/**
 * Activity, a tab of its own: what's new since you last looked, then the rest. Unread updates are one
 * row first, above the tinted new lines and untinted itself (November 30, 2026), as on the iPhone; they
 * add nothing to the counts, as likes don't there.
 */
export function ActivityColumn() {
  const { offline, path } = useApp();
  const { lines, fresh, earlier } = freshLines();
  const { all, unread } = freshUpdates();
  const picked = route(path).updates;
  // Once read, the row sits under Earlier at its time, like any other.
  const readRow = !unread.length && all[0] ? all[0] : null;
  const split = readRow ? earlier.findIndex((each) => each.at < readRow.posted) : -1;
  const before = readRow ? (split < 0 ? earlier : earlier.slice(0, split)) : earlier;
  const after = readRow && split >= 0 ? earlier.slice(split) : [];
  const isNew = fresh.length > 0 || unread.length > 0;
  return (
    <main class="col">
      <header class="head"><h1 class="title">Activity</h1>{fresh.length ? <span class="meta strong">{fresh.length} new</span> : null}</header>
      <div class="scroll">
        {!lines ? (offline ? null : <Skeleton rows={2} />)
        : !lines.length && !all.length ? <div class="note lines2"><h2 class="strong">No activity yet</h2><p class="secondary">Replies, mentions and likes show up here.</p></div>
        : (
          <>
            {unread[0] ? <UpdatesRow newest={unread[0]} picked={picked} /> : null}
            {fresh.length ? <div class="fresh">{fresh.map(line)}</div> : null}
            {isNew && (earlier.length || readRow) ? <h2 class="section meta">Earlier</h2> : null}
            {before.map(line)}
            {readRow ? <UpdatesRow newest={readRow} picked={picked} /> : null}
            {after.map(line)}
          </>
        )}
      </div>
    </main>
  );
}

/**
 * What's New beside Activity or Settings: every update, newest first, the ones unread when it opened
 * tinted, as Activity's New are, then Earlier. Each is the whole note: its build and day, the headline,
 * and the line (App3WhatsNew on the Inbox and Ship canvas, November 30, 2026; the platform that led the
 * small line is gone). Leaving it reads them (app.ts).
 */
export function UpdatesPane() {
  const { updates, updatesSeenAt } = useApp();
  const all = updates ?? [];
  const fresh = all.filter((update) => update.posted > updatesSeenAt);
  const earlier = all.filter((update) => update.posted <= updatesSeenAt);
  const row = (update: FatlineUpdate) => (
    <>
      <article class="update">
        <span class="meta">{updateMeta(update)}</span>
        <h3 class="strong"><UpdateText text={update.headline} links /></h3>
        {update.line ? <p class="text"><UpdateText text={update.line} links /></p> : null}
      </article>
      <div class="rule" />
    </>
  );
  return (
    <aside class="pane" aria-label="What’s New">
      <header class="head"><h2 class="title">What’s New</h2><Link class="tap end" href={tabHref()} label="Close"><Icon name="x" /></Link></header>
      <div class="scroll">
        {!updates ? <Skeleton rows={2} />
        : !all.length ? <p class="note meta">Nothing yet. What’s new in Fatline shows up here.</p>
        : (
          <>
            {fresh.length ? <div class="fresh">{fresh.map(row)}</div> : null}
            {fresh.length && earlier.length ? <h2 class="section meta">Earlier</h2> : null}
            {earlier.map(row)}
          </>
        )}
      </div>
    </aside>
  );
}

/**
 * The open post, and its replies under it. A reply has what it answers above it, on the line: the
 * conversation's post, then its parent, with "Show more" between them for a longer chain.
 */
export function ThreadPane() {
  const { thread, pending } = useApp();
  const [wholeFor, setWholeFor] = useState<string | null>(null);
  const drawn = thread?.data ? threadWith(thread.data, pending) : null;
  const root = drawn?.post;
  const above = root ? aboveReply(root, thread?.conversation ? threadWith(thread.conversation, pending) : null, wholeFor === root.hash) : [];
  return (
    <aside class="pane" aria-label="Post">
      <header class="head"><h2 class="title">Post</h2><Link class="tap end" href={tabHref()} label="Close"><Icon name="x" /></Link></header>
      <div class="scroll">
        {thread?.gone ? <p class="note meta">This post isn't here any more.</p>
        : !root ? <Skeleton rows={2} />
        : (
          <>
            {above.map((each, index) =>
              each.kind === "more" ? <button class="more" onClick={() => setWholeFor(root.hash)}>Show more</button>
              : <PostRow post={each.post} above={index > 0} below />,
            )}
            <OpenedPost post={root} above={above.length > 0} />
            <div class="rule" />
            {drawn!.replies.map((reply) => (
              <>
                <PostRow post={reply} replyingTo={reply.parent && reply.parent !== root.hash ? reply.parentFid : null} />
                <div class="rule" />
              </>
            ))}
          </>
        )}
      </div>
      {root && !root.deleted ? <div class="reply"><Composer parent={root} card /></div> : null}
    </aside>
  );
}

export function MembersColumn() {
  const { members, path, fid } = useApp();
  const picked = route(path).member;
  return (
    <main class="col">
      <header class="head"><h1 class="title">Members</h1><span class="meta strong">{members.length || ""}</span></header>
      <div class="scroll">
        {!members.length ? <Skeleton /> : [...members].sort((a, b) => a.username.localeCompare(b.username)).map((member) => (
          <Link class="item" href={`/members/${member.fid}`} current={member.fid === picked}>
            <Avatar fid={member.fid} username={member.username} src={member.avatar} />
            <span class="stack"><span class="name clip">{member.username}</span><span class="meta clip">{member.displayName}</span></span>
            <span class="meta">{member.fid === fid ? "You" : member.role === "admin" ? "Admin" : member.muted ? "Muted" : ""}</span>
          </Link>
        ))}
      </div>
    </main>
  );
}

export function MemberPane({ fid }: { fid: number }) {
  useApp();
  const member = memberOf(fid);
  return (
    <aside class="pane" aria-label="Member">
      <header class="head"><h2 class="title">Member</h2><Link class="tap end" href="/members" label="Close"><Icon name="x" /></Link></header>
      {member ? (
        <div class="profile">
          <Avatar fid={member.fid} username={member.username} src={member.avatar} size={64} />
          <div class="lines2"><h3 class="title">{member.displayName || member.username}</h3><span class="secondary">{member.username}</span></div>
          {member.bio ? <p class="text">{member.bio}</p> : null}
          <span class="meta">{member.role === "admin" ? "Admin · " : ""}Joined {day(member.joined)}</span>
          {member.fid === state.fid ? <Link class="btn out start" href="/settings/profile">Edit Profile</Link> : (
            <>
              <button class="btn out start" onClick={() => void mute(member.fid, !member.muted)}>{member.muted ? "Unmute" : "Mute"} {member.username}</button>
              <span class="meta">{member.muted ? "You don't see their posts, replies, or likes, or replies to them." : "You won't see their posts, replies, or likes, or replies to them. They won't know."}</span>
            </>
          )}
        </div>
      ) : <p class="note meta">Nobody here by that number.</p>}
    </aside>
  );
}

/**
 * Settings, under your name: your profile, who you've muted, the browsers signed in as you, and, apart
 * at the foot so it's hard to reach by accident, leaving. The admin has Manage Network where their
 * network has a place for it on a computer (ADMIN_URL), and no Leave: whoever runs a network can't.
 */
export function SettingsColumn() {
  const { network, path, members, accounts, passkeys: kept } = useApp();
  const { browsers, passkeys, profile, leave: leaving, updates: updatesOpen } = route(path);
  const muted = members.filter((member) => member.muted).length;
  const admin = network?.you.role === "admin";
  const manage = network?.manage?.startsWith("https://") ? network.manage : null;
  return (
    <main class="col">
      <header class="head"><h1 class="title">Settings</h1></header>
      <div class="scroll">
        <Link class="item" href="/settings/profile" current={profile}><span class="glyph"><Icon name="person" size={20} /></span><span class={`grow${profile ? " strong" : ""}`}>Profile</span><span class="meta">{network?.you.username}</span><Icon name="next" size={16} bold /></Link>
        <div class="rule inset" />
        <div class="item"><span class="glyph"><Icon name="mute" size={20} /></span><span class="grow">Muted</span><span class="meta">{muted || "No one"}</span></div>
        <div class="rule inset" />
        <Link class="item" href="/settings/browsers" current={browsers}><span class="glyph"><Icon name="laptop" size={20} /></span><span class={`grow${browsers ? " strong" : ""}`}>Browsers</span><Icon name="next" size={16} bold /></Link>
        <div class="rule inset" />
        {accounts && passkeysHere() ? (
          <>
            <Link class="item" href="/settings/passkeys" current={passkeys}><span class="glyph"><Icon name="key" size={20} /></span><span class={`grow${passkeys ? " strong" : ""}`}>Passkeys</span>{kept ? <span class="meta">{kept.length || "None"}</span> : null}<Icon name="next" size={16} bold /></Link>
            <div class="rule inset" />
          </>
        ) : null}
        {manage ? (
          <>
            <a class="item" href={manage} target="_blank" rel="noopener noreferrer"><span class="glyph"><Icon name="shield" size={20} /></span><span class="grow">Manage Network</span><Icon name="out" size={16} bold /></a>
            <div class="rule inset" />
          </>
        ) : null}
        <Link class="item" href="/settings/updates" current={updatesOpen}><span class="glyph"><Icon name="sparkles" size={20} /></span><span class={`grow${updatesOpen ? " strong" : ""}`}>What’s New</span><Icon name="next" size={16} bold /></Link>
        <div class="rule inset" />
        <a class="item" href="https://fatline.tech" target="_blank" rel="noopener noreferrer"><span class="glyph"><Icon name="phone" size={20} /></span><span class="grow">Fatline for iPhone</span><Icon name="out" size={16} bold /></a>
        <div class="rule" />
        {network && !admin ? (
          <>
            <div class="space" />
            <div class="rule" />
            <Link class="item danger" href="/settings/leave" current={leaving}><span class="glyph"><Icon name="leave" size={20} /></span><span class={`grow clip${leaving ? " strong" : ""}`}>Leave {network.name}</span></Link>
            <div class="rule" />
          </>
        ) : null}
        <p class="note meta">{location.host}{network ? `. ${network.retention === "forever" ? "Posts are kept." : `Posts vanish after ${network.retention}.`}` : ""}</p>
        {admin && !manage ? <p class="note meta">The admin pages are in Fatline on your iPhone.</p> : null}
      </div>
    </main>
  );
}

/** The most a name and a bio can be, as the network counts them (TEXT in the server's http.ts). */
const MAX_NAME = 32;
const MAX_BIO = 160;

/** A labeled box to type in. Its count shows in the last ten characters, and turns red past the end. */
function Field(props: { id: string; label: string; value: string; max: number; lines?: number; onInput: (text: string) => void }) {
  const length = [...props.value].length;
  const typed = (event: Event) => props.onInput((event.currentTarget as HTMLInputElement | HTMLTextAreaElement).value);
  return (
    <div class="field">
      <div class="field-head">
        <label class="meta strong" for={props.id}>{props.label}</label>
        {length > props.max - 10 ? <span class={`meta${length > props.max ? " danger" : ""}`}>{length} / {props.max}</span> : null}
      </div>
      {props.lines
        ? <textarea class="input" id={props.id} rows={props.lines} value={props.value} onInput={typed} />
        : <input class="input" id={props.id} type="text" autocomplete="off" value={props.value} onInput={typed} />}
    </div>
  );
}

/**
 * Your picture, name and bio on this network, as on the iPhone: a new picture applies at once, and
 * Save keeps the name and bio. The username is the Farcaster one and can't change here.
 */
export function ProfilePane() {
  const { network } = useApp();
  const you = network?.you;
  const [name, setName] = useState(you?.displayName ?? "");
  const [bio, setBio] = useState(you?.bio ?? "");
  const [busy, setBusy] = useState<"" | "saving" | "picture">("");
  const [problem, setProblem] = useState("");
  const [preview, setPreview] = useState<string | null>(null);
  const chooser = useRef<HTMLInputElement>(null);
  // On a first visit the network's answer arrives after the pane: fill the boxes once, never over typing.
  const filled = useRef(Boolean(you));
  useEffect(() => {
    if (!you || filled.current) return;
    filled.current = true;
    setName(you.displayName);
    setBio(you.bio);
  }, [you]);

  const run = async (what: "saving" | "picture", work: () => Promise<void>) => {
    setBusy(what);
    setProblem("");
    try {
      await work();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That didn't go through.");
    }
    setBusy("");
  };
  const picked = (event: Event) => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    // Drawn at once from the file, and the network's copy takes its place when it answers.
    const shown = URL.createObjectURL(file);
    setPreview(shown);
    void run("picture", () => setPicture(file)).then(() => {
      setPreview(null);
      URL.revokeObjectURL(shown);
    });
  };
  const changed = Boolean(you) && (name.trim() !== you!.displayName || bio.trim() !== you!.bio);
  const fits = [...name.trim()].length <= MAX_NAME && [...bio.trim()].length <= MAX_BIO;
  const save = (event: Event) => {
    event.preventDefault();
    if (!changed || !fits || busy) return;
    void run("saving", async () => {
      await saveProfile(name.trim(), bio.trim());
      set({ notice: "Saved" });
    });
  };
  return (
    <aside class="pane" aria-label="Profile">
      <header class="head"><h2 class="title">Profile</h2><Link class="tap end" href="/settings" label="Close"><Icon name="x" /></Link></header>
      <div class="scroll">
        {!you ? <Skeleton rows={1} /> : (
          <form class="profile" onSubmit={save}>
            {preview ? <img class="av s64" src={preview} alt="" width={64} height={64} /> : <Avatar fid={you.fid} username={you.username} src={you.avatar} size={64} />}
            <div class="btns">
              <input ref={chooser} type="file" accept="image/jpeg,image/png,image/gif" hidden onChange={picked} />
              <button type="button" class="btn out small" disabled={busy !== ""} onClick={() => chooser.current?.click()}>{busy === "picture" ? "Changing…" : "Change Picture"}</button>
              {you.ownAvatar ? <button type="button" class="btn out small" disabled={busy !== ""} onClick={() => void run("picture", () => setPicture(null))}>Use Farcaster Picture</button> : null}
            </div>
            <Field id="profile-name" label="Name" value={name} max={MAX_NAME} onInput={setName} />
            <Field id="profile-bio" label="Bio" value={bio} max={MAX_BIO} lines={3} onInput={setBio} />
            <div class="pair"><span class="strong">{you.username}</span><span class="meta">Your username, from Farcaster.</span></div>
            {problem ? <p class="meta danger" role="alert">{problem}</p> : null}
            <button class="btn start" disabled={!changed || !fits || busy !== ""}>{busy === "saving" ? "Saving…" : "Save"}</button>
          </form>
        )}
      </div>
    </aside>
  );
}

/** The question before leaving, in the iPhone's words. Leaving ends every key, so this browser forgets what it kept. */
export function LeavePane() {
  const { network } = useApp();
  const [leaving, setLeaving] = useState(false);
  const name = network?.name ?? "this network";
  const go = async () => {
    setLeaving(true);
    await leave();
    setLeaving(false);
  };
  return (
    <aside class="pane" aria-label={`Leave ${name}`}>
      <header class="head"><h2 class="title grow clip">Leave {name}?</h2><Link class="tap end" href="/settings" label="Close"><Icon name="x" /></Link></header>
      <div class="profile">
        {network?.you.role === "admin" ? <p>The person who runs this network can't leave it.</p> : (
          <>
            <p>Your posts, replies, and likes here are deleted. You can ask to join again.</p>
            <span class="meta">It signs you out of {name} everywhere: this browser, your iPhone, and any other browser.</span>
            <div class="btns">
              <button class="btn danger" disabled={leaving} onClick={() => void go()}>{leaving ? "Leaving…" : `Leave ${name}`}</button>
              <Link class="btn out" href="/settings">Cancel</Link>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

/**
 * The browsers signed in as you: each a phone signed in by a scan, each that joined with a key of its
 * own (an invite or a passkey), and this one. Signing this browser out when it's the only way into the
 * account (a key of its own, and no passkey) asks first.
 */
export function BrowsersPane() {
  const { keys, accounts, passkeys, passkeysStale } = useApp();
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const own = ownKey();
  const browsers = browserKeys(keys ?? [], own);
  const apps = (keys ?? []).length - browsers.length;
  const signOut = (key: string) => {
    // A list that couldn't be read again counts as unknown, so it asks rather than trusting an old one.
    if (key === own && onlyWayIn(accounts, changesPasskeys(), passkeysStale ? null : passkeys)) {
      readyLastWayIn();
      return setAsking(true);
    }
    void endKey(key);
  };
  const save = async () => {
    setBusy(true);
    setProblem("");
    const trouble = await addPasskey();
    setBusy(false);
    if (trouble) setProblem(trouble);
    else setAsking(false);
  };
  return (
    <aside class="pane" aria-label="Browsers">
      <header class="head"><h2 class="title">Browsers</h2><Link class="tap end" href="/settings" label="Close"><Icon name="x" /></Link></header>
      <div class="scroll">
        {!keys ? <Skeleton rows={1} /> : browsers.map((key) => (
          <>
            <div class="item tall">
              <span class="stack"><span class="name clip">{browserTitle(key)}</span><span class="meta clip">{key.key === own ? "This browser · " : ""}{key.signedIn ? "Signed in" : "Not signed in"} · Added {day(key.added)}</span></span>
              <button class="btn out small" disabled={busy} onClick={() => signOut(key.key)}>Sign Out</button>
            </div>
            {asking && key.key === own ? (
              <div class="profile" role="alert">
                <p>This browser is the only way into your account. Save a passkey first, or you'll need your admin to get back in.</p>
                <div class="btns">
                  <button class="btn" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save a Passkey"}</button>
                  <button class="btn danger" disabled={busy} onClick={() => void endKey(key.key)}>Sign Out Anyway</button>
                </div>
                {problem ? <p class="meta danger">{problem}</p> : null}
                <div />
              </div>
            ) : null}
            <div class="rule" />
          </>
        ))}
        <p class="note meta">Each browser has a key of its own. Signing one out ends that key and clears the posts kept there.{apps ? ` ${apps === 1 ? "Your app stays" : `Your ${apps} apps stay`} signed in.` : ""}</p>
      </div>
    </aside>
  );
}

/**
 * The member's passkeys on this network (docs/NETWORK.md, Passkeys): each with its name and when it
 * was added and last used, Add a Passkey, and Remove, which asks first. A browser a phone signed in by
 * scanning lists them and can't change them, as the network says (403).
 */
export function PasskeysPane() {
  const { passkeys, network } = useApp();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const can = changesPasskeys();
  const run = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setProblem("");
    const trouble = await work();
    setBusy(false);
    setAsking(null);
    if (trouble) setProblem(trouble);
  };
  return (
    <aside class="pane" aria-label="Passkeys">
      <header class="head"><h2 class="title">Passkeys</h2><Link class="tap end" href="/settings" label="Close"><Icon name="x" /></Link></header>
      <div class="scroll">
        {!passkeysHere() ? null : !passkeys ? <Skeleton rows={1} /> : passkeys.map((passkey) => (
          <>
            <div class="item tall">
              <span class="stack"><span class="name clip">{passkey.label ?? "Passkey"}</span><span class="meta clip">Added {day(passkey.added)} · {passkey.used ? `Last used ${day(passkey.used)}` : "Not used yet"}</span></span>
              {!can ? null : asking === passkey.id && passkeys.length > 1 ? (
                <span class="btns">
                  <button class="btn danger small" disabled={busy} onClick={() => void run(() => removePasskey(passkey.id))}>Remove</button>
                  <button class="btn out small" disabled={busy} onClick={() => setAsking(null)}>Cancel</button>
                </span>
              ) : <button class="btn out small" disabled={busy} onClick={() => setAsking(passkey.id)}>Remove</button>}
            </div>
            {can && asking === passkey.id && passkeys.length === 1 ? (
              <div class="profile" role="alert">
                <p>This is your last passkey. Without one, getting in on a new browser needs your admin.</p>
                <div class="btns">
                  <button class="btn danger" disabled={busy} onClick={() => void run(() => removePasskey(passkey.id))}>Remove Anyway</button>
                  <button class="btn out" disabled={busy} onClick={() => setAsking(null)}>Cancel</button>
                </div>
                <div />
              </div>
            ) : null}
            <div class="rule" />
          </>
        ))}
        {passkeys?.length === 0 ? <p class="note">No passkeys yet.</p> : null}
        {can ? (
          <div class="profile">
            <button class="btn start" disabled={busy} onClick={() => void run(addPasskey)}>{busy && !asking ? "Saving…" : "Add a Passkey"}</button>
            {problem ? <p class="meta danger" role="alert">{problem}</p> : null}
          </div>
        ) : <p class="note meta">{passkeysHere() ? SCAN_ONLY_LINE : "This account's passkeys work once this network has left Farcaster."}</p>}
        <p class="note meta">A passkey signs you in to {network?.name ?? location.host} on a new computer or phone. Removing one leaves devices it let in signed in.</p>
      </div>
    </aside>
  );
}

/** A post's pictures, one at a time, over everything. Escape, or a click beside the picture, closes it. */
export function Viewer() {
  const { viewer } = useApp();
  if (!viewer) return null;
  const { pictures, index, caption } = viewer;
  const show = (to: number) => set({ viewer: { pictures, index: to, caption } });
  const close = () => set({ viewer: null });
  const keyed = (event: KeyboardEvent) => {
    if (event.key === "Escape") close();
    if (event.key === "ArrowLeft" && index > 0) show(index - 1);
    if (event.key === "ArrowRight" && index < pictures.length - 1) show(index + 1);
  };
  const picture = pictures[index]!;
  return (
    <div class="viewer" role="dialog" aria-label={`Picture ${index + 1} of ${pictures.length}`} tabIndex={-1} onKeyDown={keyed} ref={(element) => element?.focus()}>
      <header><button class="round" aria-label="Close" onClick={close}><Icon name="x" /></button><span class="strong">{index + 1} of {pictures.length}</span><span class="tap" /></header>
      <div class="stage" onClick={(event) => event.target === event.currentTarget && close()}>
        <button class="round" aria-label="Previous picture" disabled={index === 0} onClick={() => show(index - 1)}><Icon name="back" /></button>
        <img src={picture.src} alt="" width={picture.width} height={picture.height} />
        <button class="round" aria-label="Next picture" disabled={index === pictures.length - 1} onClick={() => show(index + 1)}><Icon name="next" /></button>
      </div>
      <footer><span class="strong">{caption.name}</span> {caption.text}</footer>
    </div>
  );
}

/** One line about the last thing that went wrong, or was kept, over everything for a few seconds. */
export function Notice() {
  const { notice } = useApp();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => set({ notice: "" }), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  return notice ? <div class="toast" role="alert">{notice}</div> : null;
}
