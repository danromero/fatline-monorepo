# Feed threading

How a network's feed groups replies into conversations. The network does the grouping (`GET /feed?threads=1`, [NETWORK.md](NETWORK.md)), and apps draw what it sends. Decided November 24, 2026.

A conversation is a post and every reply under it, replies to replies included. Each conversation is one stack in the feed:

```text
R      the post
┆
┆ Show more     when there are other replies
┆
a      the newest reply's parent, when it's another reply
│
b      the newest reply
```

## Rules

1. **One conversation, one spot.** It shows once, at the time of its newest post you can see. A new reply moves it to the top.
2. **The post on top, the newest reply at the bottom,** joined by a line down the avatar column. No "Replying to" inside a stack: the line says it.
3. **The newest reply brings its parent** when the parent is another reply, so it never answers something you can't see. At most 3 posts.
4. **"Show more" between the post and the rest** when other replies you could see are behind them. Never a count. Tapping it opens the post.
5. **Branches:** only the newest reply's branch shows. The others are behind "Show more".
6. **Deleted:** a post or reply deleted while it had replies shows as a "This post was deleted" card in its place. A deleted post with nothing left under it stays out. On iPhone, a post or reply that doesn't check out against its author's signature and key shows the same way, as "Post hidden" or "Reply hidden", here and on the post's screen ([NETWORK.md](NETWORK.md#what-the-admin-can-and-cant-do)).
7. **Muted:** a conversation whose post is by someone you muted stays out. Replies by people you muted, and every reply under one however deep, don't show and don't count toward "Show more". A reply elsewhere that mentions them still shows.
8. **Taps:** the post or "Show more" opens the post. A reply opens the post with that reply lit.

Decided by the owner, November 24, 2026: "Show more" never shows a count, replies can answer replies, and a new reply moves its conversation up, as on X.

## What the network sends

`GET /feed?threads=1` answers `{ "items": [{ "post", "replies", "more" }], "next" }`, 50 conversations a page:

- **`post`:** the conversation's post, or its placeholder.
- **`replies`:** 0 to 2 posts, oldest first: the newest reply's parent when that's another reply, then the newest reply.
- **`more`:** whether other replies you could see are behind them.

Order comes from `active`, a column on each post: the time of the newest post in its conversation. Triggers keep it, and each reply's `root`, whichever Worker writes (`network/src/server/migrations.ts`). So the feed reads 51 posts in order however long a thread gets, then the newest 3 replies you can see in each conversation that has any. Three are enough to know the newest, its parent, and whether anything is left. Within a page, items sort by what you can see, so a muted person's reply doesn't lift a conversation past others.

Apps that ask for `replies=1` still get every reply as its own post, by time.

## Drawing it

- **The line:** 2 points wide in the avatar column, from 4 under one avatar to 4 above the next.
- **"Show more":** a 44-point row on the text column, with the line dotted through it.
- **The stack:** a divider under it, none between its posts.

## The post's screen

Tapping into a conversation opens a post's screen: its post, or a reply. It reads the whole conversation (`GET /posts/{post}`, every reply oldest first) and lays it out on the phone. Approved November 24, 2026, on the [opened-post canvas](https://claude.ai/artifact/R2ej7UVhJbxi32ewCV1kwD), its last two rows.

1. **Stacks under the open post.** Each reply to it, oldest first, is a stack built as the feed builds one, starting from that reply: the reply, then its newest reply, after that one's parent when it answers another reply, and "Show more" between them when other replies are behind. So three in a chain show whole here, where the feed, whose stack starts at the post, puts "Show more" over the first.
2. **A reply opens on its own screen.** Tapping a reply, or a stack's "Show more", opens that reply in the post's layout, with what it answers above it as rows on the line: the conversation's post, then the parent. A longer chain shows the post, "Show more", and the parent; that "Show more" fills in the rest. Its replies stack under it by rule 1. It opens at itself, with what it answers a scroll up.
3. **Every reply has Reply.** Its count is its own replies. Reply on a reply lights it, keeps it just above the card, and the card says "Replying to" whom; × goes back to answering the open post and keeps the text. The bar at rest answers the open post.
4. **Sent.** The reply lands at the bottom of its stack, under what it answers, scrolls into view, and keeps that place on the screen while it's open. "Reply sent" shows in the title bar.
5. **Lit.** Opened from the feed or a notification with a reply lit, that reply shows in its stack in the newest one's place, and lights for a moment.
6. **Muted.** The network leaves out replies by people you muted and every reply under one, however deep. The screen, which only shows what reaches the post, would leave those out too.

`apple/Tests/NetworkConversationTests.swift` reads these the way the table below does: `av +a b^v c^` is a, "Show more" opening a, b, c, with `^` and `v` for the line coming in and going on.

## Reading a case

- **Posts,** oldest first. `a<R` means a replies to R. `R!` is deleted once everything is posted. `b~` is by someone you muted.
- **Feed shows:** stacks newest first, with ` / ` between them. `...` is "Show more".

`network/test/threads.test.ts` runs every row. Each row posts as members of a test network, reads the feed, writes the answer back in this notation, and compares. To change a rule, change its rows here and there in the same commit.

| Posts | Feed shows | Checks |
| --- | --- | --- |
| `R a<R` | `R a` | F1 · One reply |
| `R a<R b<R` | `R ... b` | F2 · Two replies |
| `R a<R b<R c<R d<R e<R` | `R ... e` | F3 · Five replies |
| `R S a<R` | `R a / S` | F4 · An old post gets a reply: it moves up |
| `R S a<R b<S c<R` | `R ... c / S b` | F5 · Two conversations |
| `R! a<R b<R` | `R! ... b` | F6 · The post was deleted |
| `R a<R b~<R c<R` | `R ... c` | F7 · A reply from someone you muted |
| `R a<R b<a` | `R a b` | N1 · A chain of three |
| `R a<R b<a c<b` | `R ... b c` | N2 · A chain of four |
| `R a<R b<a c<b d<c e<d` | `R ... d e` | N3 · A long chain |
| `R a<R b<a c<R` | `R ... c` | N4 · Two branches, newest on the short one |
| `R a<R b<R c<a` | `R ... a c` | N5 · Two branches, newest on the deep one |
| `R a<R b<a c<a` | `R ... a c` | N6 · Two replies to one reply |
| `R` | `R` | A post, no replies |
| `R!` | `(nothing)` | Deleted, no replies: stays out |
| `R~ a<R` | `(nothing)` | A muted person's post: whole conversation out |
| `R a<R S` | `S / R a` | Newer post above an older conversation |
| `R a<R b<R c~<R` | `R ... b` | Newest reply is muted: the one before shows |
| `R a<R b~<R` | `R a` | Only other reply is muted: no Show more |
| `R a~<R b<a c<b` | `R` | M1 · Everything under a muted reply stays out, however deep |
| `R a<R b~<a c<b d<c` | `R a` | M2 · A muted reply deep in a chain: the reply above it shows, nothing under it |
| `R a<R b~<a c<R d<b e<d` | `R ... c` | M3 · A newer reply under the muted one doesn't take the newest's place |
| `R a!<R b<a` | `R a! b` | A deleted parent shows as a card |

Also tested there:

- **Pages:** a conversation shows once across pages, even when its post is older than the cursor.
- **Between reads:** a new reply moves its conversation to the top, once.
- **Old apps:** `replies=1` still gets every reply as its own post.

`cost.test.ts` holds the threaded feed's read budget, and `triggers.test.ts` checks `root` and `active`.

## Every case, drawn

**F1 · One reply** `R a<R` → `R a`

```text
Posts               Feed
R                   R
└─ a  (newest)      │
                    a
```

**F2 · Two replies** `R a<R b<R` → `R ... b`

```text
Posts               Feed
R                   R
├─ a                ┆
└─ b  (newest)      ┆ Show more
                    ┆
                    b
```

**F3 · Five replies** `R a<R b<R c<R d<R e<R` → `R ... e`

```text
Posts               Feed
R                   R
├─ a                ┆
├─ b                ┆ Show more
├─ c                ┆
├─ d                e
└─ e  (newest)
```

**F4 · An old post gets a reply: it moves up** `R S a<R` → `R a / S`

```text
Posts               Feed
R                   R
└─ a  (newest)      │
S                   a
                    ────────
                    S
```

**F5 · Two conversations** `R S a<R b<S c<R` → `R ... c / S b`

```text
Posts               Feed
R                   R
├─ a                ┆
└─ c  (newest)      ┆ Show more
S                   ┆
└─ b  (newest)      c
                    ────────
                    S
                    │
                    b
```

**F6 · The post was deleted** `R! a<R b<R` → `R! ... b`

```text
Posts               Feed
R!                  (deleted)
├─ a                ┆
└─ b  (newest)      ┆ Show more
                    ┆
                    b
```

**F7 · A reply from someone you muted** `R a<R b~<R c<R` → `R ... c`

```text
Posts               Feed
R                   R
├─ a                ┆
├─ b~               ┆ Show more
└─ c  (newest)      ┆
                    c
```

**N1 · A chain of three** `R a<R b<a` → `R a b`

```text
Posts                  Feed
R                      R
└─ a                   │
   └─ b  (newest)      a
                       │
                       b
```

**N2 · A chain of four** `R a<R b<a c<b` → `R ... b c`

```text
Posts                     Feed
R                         R
└─ a                      ┆
   └─ b                   ┆ Show more
      └─ c  (newest)      ┆
                          b
                          │
                          c
```

**N3 · A long chain** `R a<R b<a c<b d<c e<d` → `R ... d e`

```text
Posts                           Feed
R                               R
└─ a                            ┆
   └─ b                         ┆ Show more
      └─ c                      ┆
         └─ d                   d
            └─ e  (newest)      │
                                e
```

**N4 · Two branches, newest on the short one** `R a<R b<a c<R` → `R ... c`

```text
Posts               Feed
R                   R
├─ a                ┆
│  └─ b             ┆ Show more
└─ c  (newest)      ┆
                    c
```

**N5 · Two branches, newest on the deep one** `R a<R b<R c<a` → `R ... a c`

```text
Posts                  Feed
R                      R
├─ a                   ┆
│  └─ c  (newest)      ┆ Show more
└─ b                   ┆
                       a
                       │
                       c
```

**N6 · Two replies to one reply** `R a<R b<a c<a` → `R ... a c`

```text
Posts                  Feed
R                      R
└─ a                   ┆
   ├─ b                ┆ Show more
   └─ c  (newest)      ┆
                       a
                       │
                       c
```

## Where it lives

| What | Where |
| --- | --- |
| The feed's query | `network/src/server/posts.ts`, `threadedFeed` |
| `root`, `active`, and their triggers | `network/src/server/migrations.ts`, the last migration |
| Placeholders for deleted replies | `network/src/server/deletion.ts` |
| The test table | `network/test/threads.test.ts` |
| The app's model: reading stacks, and moving a sent reply's stack to the top | `apple/Shared/NetworkThreads.swift`, tested in `apple/Tests/NetworkThreadsTests.swift` |
| The iPhone's stacks: the line and "Show more" | `apple/iPhone/NetworkFeedStack.swift` |
| The post's screen: what it shows | `apple/Shared/NetworkConversation.swift`, tested in `apple/Tests/NetworkConversationTests.swift` |
| The post's screen: drawing it, Reply on a reply | `apple/iPhone/NetworkHome.swift`, `NetworkThreadView` |
| A demo with a stack of each kind | `network/client/phone-demo.ts` (`npm run demo:phone`; `/nest?text=` adds a reply to a reply) |
