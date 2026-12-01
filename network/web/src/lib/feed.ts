import type { ActivityItem, ActivityPage, BrowserNote, FeedJoin, Post, Thread, ThreadsPage } from "../../../src/protocol/api.ts";

/** One row of the feed column, top to bottom. */
export type Row =
  | { kind: "post"; post: Post; /** A line comes down into it, and one leaves it. */ above: boolean; below: boolean; /** Whose reply it answers, when not the conversation's first post. */ replyingTo: number | null; /** Ends its conversation, so a rule follows. */ last: boolean }
  | { kind: "more"; root: Post };

/**
 * The feed's rows: each conversation as a stack (its first post, "Show more" when replies are behind
 * it, then its newest reply after that reply's parent). Who joined is in Activity (`activityLines`).
 */
export function feedRows(page: ThreadsPage): Row[] {
  const rows: Row[] = [];
  for (const item of page.items) {
    const stack = [item.post, ...item.replies];
    stack.forEach((post, index) => {
      const last = index === stack.length - 1;
      rows.push({ kind: "post", post, above: index > 0, below: !last, replyingTo: index > 0 && post.parentFid !== item.post.fid ? post.parentFid : null, last });
      if (index === 0 && item.more) rows.push({ kind: "more", root: item.post });
    });
  }
  return rows;
}

/** The post a reply's conversation started from, which its pane reads to show what it answers. Null for a post. */
export const conversationOf = (post: Post | null | undefined) => (post?.parent ? (post.root ?? post.parent) : null);

/** Above a reply in its pane: the conversation's post, `more` when the chain is longer, and what it answers. */
export type Above = { kind: "post"; post: Post } | { kind: "more" };

/**
 * What a reply answers, drawn above it in its pane on the line, as the iPhone's post screen does
 * (docs/FEED-THREADING.md, "The post's screen", rule 2): the conversation's post, then the parent. A
 * longer chain shows the post, "Show more", and the parent, until `whole` fills in the rest. Read from
 * `conversation`, the post's whole thread. Nothing for a post, or before the conversation is read.
 * A link the conversation doesn't have, past its first page of replies, leaves the post and what it did find.
 */
export function aboveReply(post: Post, conversation: Thread | null, whole = false): Above[] {
  if (!post.parent || !conversation) return [];
  const top = conversation.post;
  const byHash = new Map([top, ...conversation.replies].map((each) => [each.hash, each]));
  const chain: Post[] = [];
  for (let at = byHash.get(post.parent); at && !chain.includes(at); at = at.parent ? byHash.get(at.parent) : undefined) {
    chain.unshift(at);
    if (at.hash === top.hash) break;
  }
  if (chain[0]?.hash !== top.hash) chain.unshift(top);
  const shown: Above[] = chain.map((each) => ({ kind: "post", post: each }));
  return chain.length > 2 && !whole ? [shown[0]!, { kind: "more" }, shown.at(-1)!] : shown;
}

/**
 * One line of Activity: something about a post, a browser that was signed in to this account, or who
 * joined, newest first.
 */
export type ActivityLine = { at: number; item: ActivityItem } | { at: number; browser: BrowserNote } | { at: number; joins: FeedJoin[] };

/**
 * What Activity lists, newest first: its items, each at the time it happened (a like at its newest
 * like), the browsers signed in lately, each at the time a device approved it, and who joined, where
 * joins with nothing between them share a line ("ava and jules joined"), unless one is newer than
 * `seenAt` and the other isn't, so New never names someone seen before. `own` is this browser's key,
 * which it doesn't tell itself about.
 */
export function activityLines(page: ActivityPage, own: string, seenAt = Infinity): ActivityLine[] {
  const lines: ActivityLine[] = [
    ...page.items.map((item) => ({ at: item.kind === "like" ? item.time : item.post.time, item })),
    ...(page.browsers ?? []).filter((browser) => browser.key !== own).map((browser) => ({ at: browser.added, browser })),
    ...(page.joins ?? []).map((join) => ({ at: join.time, joins: [join] })),
  ];
  // Items arrive in order, and a sort keeps ties as they came.
  lines.sort((a, b) => b.at - a.at);
  return lines.reduce<ActivityLine[]>((shared, line) => {
    const last = shared.at(-1);
    if (last && "joins" in last && "joins" in line && last.at > seenAt === line.at > seenAt) last.joins.push(...line.joins);
    else shared.push(line);
    return shared;
  }, []);
}

/**
 * "helen", "helen and theo", "helen, theo, and sana", and past the names it has, "helen, theo, and
 * 3 others", as the iPhone says it. `names` are the newest first, of `count` people.
 */
export function peopleNames(names: string[], count = names.length) {
  const total = Math.max(count, names.length);
  // Everyone by name when it has them all, or else two names and the rest as a number.
  const shown = total <= names.length ? names : names.slice(0, 2);
  const others = total - shown.length;
  const parts = others ? [...shown, others === 1 ? "1 other" : `${others} others`] : shown;
  return parts.length <= 2 ? parts.join(" and ") : `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}`;
}

type Picture = Extract<Post["embeds"][number], { type: "image" }>;

/** A post's first picture: what a like's Activity row shows at its end, as on X and the iPhone. */
export const firstPicture = (post: Post) => post.embeds.find((embed): embed is Picture => embed.type === "image");

/** Whether a link embed shows as a card with the page's own words, which needs a title (`Cards`). */
export const hasCard = (embed: Post["embeds"][number]): embed is Extract<Post["embeds"][number], { type: "link" }> =>
  embed.type === "link" && embed.post === undefined && Boolean(embed.preview?.title);

/**
 * What's left of `text` without the link at its end, when a card under the text says that link, and
 * whether the card is a quote's. Null when the end is no such link.
 */
function withoutEndLink(text: string, post: Post, host: string): { text: string; quote: boolean } | null {
  const end = /(?:^|\s)(\S+)\s*$/.exec(text);
  if (!end) return null;
  const rest = text.slice(0, end.index).trimEnd();
  const link = end[1]!;
  const quoted = /^https:\/\/([^\s/]+)\/p\/(0x[0-9a-fA-F]{40})$/.exec(link);
  if (quoted) {
    const here = quoted[1]!.toLowerCase() === host.toLowerCase();
    const [url, hash] = [link.toLowerCase(), quoted[2]!.toLowerCase()];
    const carded = post.embeds.some((embed) =>
      embed.type === "post" ? here && embed.hash.toLowerCase() === hash : embed.type === "link" && embed.post !== undefined && embed.url.toLowerCase() === url);
    if (carded) return { text: rest, quote: true };
  }
  // An app may send `https://` for an address typed without it.
  const carded = post.embeds.some((embed) => hasCard(embed) && (embed.url === link || embed.url === `https://${link}`));
  return carded ? { text: rest, quote: false } : null;
}

/**
 * A post's text as it shows: without the links at its end that a card under it says, as on X.
 * - **A link to a post on this network,** `host`, with a quote's card or "This post was deleted", as on
 *   the iPhone. One the network sent no post for stays, as a network before quotes does. A link with
 *   another host goes only when the network sent a post for that very link, as one that moved does for
 *   the address it had before (docs/NETWORK.md, A network that moves).
 * - **A link to a page,** with the card its author's app made. One with no card stays, since the link
 *   is then all there is.
 * A link in the middle stays.
 */
export function shownText(post: Post, host: string) {
  let text = post.text;
  for (let cut = withoutEndLink(text, post, host); cut; cut = withoutEndLink(text, post, host)) text = cut.text;
  return text;
}

/**
 * The words an Activity row shows for a post, as the iPhone does: its text as it shows, or for one
 * without, that it quotes a post, or its link. Empty for a post that's only pictures, since its
 * pictures show.
 */
export function postLine(post: Post, host: string) {
  const text = shownText(post, host);
  if (text.trim()) return text;
  // Only links, each with a card: a quote says so, and a page's link falls to its label below.
  for (let rest = post.text, cut = withoutEndLink(rest, post, host); cut; rest = cut.text, cut = withoutEndLink(rest, post, host)) {
    if (cut.quote) return "Quoted post";
  }
  const link = post.embeds.find((embed) => embed.type === "link");
  if (link) return linkLabel(link.url);
  if (firstPicture(post)) return "";
  if (post.embeds.some((embed) => embed.type === "post")) return "Quoted post";
  return post.parent ? "Reply" : "Post";
}

/** A link as a few words: its host without "www.", and its path. */
export function linkLabel(url: string) {
  try {
    const { host, pathname } = new URL(url);
    return host.replace(/^www\./i, "") + (pathname === "/" ? "" : pathname);
  } catch {
    return url;
  }
}
