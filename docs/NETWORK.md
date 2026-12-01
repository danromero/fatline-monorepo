# Fatline networks

A Fatline network is a small private social network on one server: everyone in it can read everyone else, and nobody outside can read anything. People join with an invite from its admin, and pick a username there. The network keeps every account itself: there's nothing outside it to sign up with, and nothing it says reaches anywhere else.

This is version 1 of what a network server answers and how the apps sign what they send. It's written so anyone can build a client or a server against it.

Networks began with Farcaster accounts, checked against Farcaster's ID registry on Optimism. Since December 2026 a network has none: [Leaving Farcaster](#leaving-farcaster) says what became of them, for clients that still meet a network that had them. Messages keep the shape of Farcaster's, and members keep the word `fid` for their number.

## Addresses

A network's address is an HTTPS origin, such as `https://friends.example.com`. Its **host** is the lowercase host name and any port, with no scheme or path, as in `friends.example.com` or `friends.example.com:8443`. Signed text below names the network by its host. For local testing, apps may also accept `http://localhost`. A server answers only over HTTPS, apart from local testing: over plain HTTP it moves pages to HTTPS and refuses everything else, and over HTTPS it sends `Strict-Transport-Security`.

An invite code is written the way the apps already read codes, the code and then the host:

```
CODE@friends.example.com
```

A code is 1 to 128 characters from `A-Z a-z 0-9 - . _ ~`.

### A network that moves

Every signature names the host, and the apps know a network by it, so a network that changes its address is, to an app, another network. A server may keep answering at an address it had before (`FORMER_HOSTS`), only to say where it went. It reads nothing there.

- **A page** (`GET` or `HEAD` outside `/api`) answers `308` to the same path on the new host.
- **The API** answers with `{ "message", "code": "moved", "host": "<new host>" }`, in three ways, so apps from before this act on it:
  - a request that carries a session, `401`, so the app signs in again;
  - `POST /session`, `403` with `"status": "refused"`, which an app shows as a network it's no longer in and can remove;
  - anything else, `410`.
- **`/sw.js`** answers a worker that removes the old address's copy of the web app. Apple's association file answers `404`, so an app whose Associated Domains name that one host stops opening its links itself; one that names every host of a domain (`*.example.com`) reads the domain's file and keeps opening them.
- **A link to a post** written with the old host still shows as a quote ([Links to posts](#links-to-posts)).

At the new address, a join, a sign-in and a browser's link must name the new host. Keys approved and sessions started before the move still work there, since it's the same network. An app that knows only the old address adds the network again at the new one, which approves a new network key for it.

Posts signed before the move stay. An app that checks posts against their author's keys (the iPhone's does) hides the older ones: their keys' approvals name the old host ([`GET /keys/{key}`](#members)), and a picture's address inside a signed post names the old host too.

## Keys

Three things prove who someone is. Each approves the next.

| | Kept | Approved by |
| --- | --- | --- |
| Device key, Ed25519 | On the device, one per network | The network itself: an [invite](#accounts) opened the account on it, or a [passkey](#passkeys) or a [welcome-back link](#welcome-back-links) let it in |
| Network key, Ed25519 | On the device, one per network | The device key, when the device joins that network |
| Session token | On the device, one per network | The server, when the network key signs in |

A network key is good only on the network its approval names, so posts can't be moved from one network to another.

### Device keys

A device key is the network's to take. It signs its own request to be let in, so the network knows the device holds it: `accountText` when an invite opens an account ([Accounts](#accounts)), and `deviceText` when a passkey or a welcome-back link lets it in. Nothing outside the network approves it, so a post checks back to a device this network let in, and no further ([What the admin can and can't do](#what-the-admin-can-and-cant-do)).

Until December 2026 a Farcaster account's device key was approved by its custody address instead, with an EIP-712 signature that a server checked against Farcaster's ID registry on Optimism. Such device keys are still there on networks that had Farcaster members, and keep working (`how` is `custody` in [`GET /keys/{key}`](#members)); no new one is taken ([Leaving Farcaster](#leaving-farcaster)).

### Network key approval

The device key signs these UTF-8 bytes with Ed25519. Lines end in `\n`, and there's none after the last line:

```
Fatline network key
network: friends.example.com
fid: 3
key: 0x<the network key, 64 lowercase hex digits>
issued: 1762876800
```

`issued` is Unix seconds. A server accepts an approval issued no more than 10 minutes from its own clock.

### Signing in

The network key signs these bytes the same way:

```
Fatline session
network: friends.example.com
fid: 3
issued: 1762876800
nonce: 0x<16 random bytes, 32 lowercase hex digits>
```

The nonce means no two sign-ins sign the same text. A server accepts each signature once, within 5 minutes of `issued`.

## Messages

Posts, replies, likes, and deletions are Farcaster messages. They use the protobuf schema, BLAKE3 hash, and Ed25519 signature that Farcaster uses, encoded the way the Fatline apps already encode casts, with two differences:

- **The `network` field is left out.** It's 0, which no Farcaster node accepts, so a network's posts can't be published on Farcaster.
- **The signer is a network key.** Farcaster has never seen that key.

### The message

| Field | Value |
| --- | --- |
| `data` (1) and `data_bytes` (7) | The same `MessageData` bytes in both |
| `hash` (2) | The first 20 bytes of the BLAKE3 hash of those bytes |
| `hash_scheme` (3) | 1, BLAKE3 |
| `signature` (4) | Ed25519 over the 20-byte hash |
| `signature_scheme` (5) | 1, Ed25519 |
| `signer` (6) | The network key |

`MessageData` holds `type` (1), `fid` (2), `timestamp` (3) in seconds since January 1, 2021 UTC, no `network` (4), and one body.

### Types

| Type | Body | Rules |
| --- | --- | --- |
| `CAST_ADD` (1) | `cast_add_body` (5) | A post or a reply. See below |
| `CAST_REMOVE` (2) | `cast_remove_body` (6), `target_hash` (1) | Deletes one of your own posts or replies |
| `REACTION_ADD` (3) | `reaction_body` (7) with `type` (1) = 1, like, and `target_cast_id` (2) | Likes a post or reply on this network |
| `REACTION_REMOVE` (4) | The same | Takes a like back |

A server refuses any other type and any field not listed here.

### Posts and replies

In `cast_add_body`:

| Field | Rule |
| --- | --- |
| `text` (4) | Up to 280 characters as a person sees them, counted as grapheme clusters with each mention shown as `@username`, and up to 1,024 bytes. It can be empty only when there's an embed. It can't have characters that reverse the text around them (U+202A to U+202E and U+2066 to U+2069), tags outside a flag emoji, or variation selectors with nothing before them to vary |
| `mentions` (2) and `mentions_positions` (5) | Up to 10, as Farcaster writes them: each name leaves the text, and its FID and byte offset are kept. Only members can be mentioned |
| `embeds` (6) | Up to 10 images, and up to 2 links or quotes besides, in any order: each a `url` (1) or a `cast_id` (2). See below. Servers before November 25, 2026 took 2 in all |
| `parent_cast_id` (3) | Present for a reply. It names a post or another reply on this network that isn't deleted. A reply's conversation is the post at the top of its chain, its `root` |
| `parent_url` (7) | Only `fatline:story`, which makes it a [story](#stories), on a network that takes them. Anywhere else it's refused |
| `type` (8) | Not used |

An embed is one of three things:

- **An image:** a `url` of the form `https://<host>/m/<id>`, for an image the same person uploaded to this network.
- **A link:** any other `https` URL, up to 256 bytes, with none of the characters display names can't have.
- **A quote:** a `cast_id` naming a post on this network.

A `cast_id`, as a quote, a reply's parent, or a like's target, can name a [reply from `feedback`](#feedback): its `fid` is 0, and since an encoder like Farcaster's leaves a 0 out, a `cast_id` with no `fid` names one too. It must still match the post's own FID, so it names nothing else. Servers before November 27, 2026 refuse FID 0.

Links in the text can be tapped in the apps, whether or not they're also embeds. A link embed that's one of this network's own [post links](#links-to-posts) counts as a quote of that post too: in answers and in its author's activity.

### Time

A server accepts a timestamp from 24 hours before its own clock to 10 minutes after it, so an app can resend the same bytes after a send it isn't sure of.

### Sending the same message again

Sending bytes the server already has answers as if they were new. A deleted post's hash can't be added again.

## Deleting

| What happens | Effect |
| --- | --- |
| Someone deletes a post or reply | It goes, along with its likes and any images only it used. If it has replies, it stays as a placeholder with no content, and the replies stay under it. Posts quoting it keep their quote, which comes back as `null` |
| The admin removes someone, or they leave | Their posts, replies, likes, and images go, and so do their keys and sessions. Placeholders stay where others replied |
| Retention is set to 30 or 14 days | Each post or reply is deleted that many days after its timestamp, by the same rules |
| A story's day ends | It goes 24 hours after its timestamp, whatever the retention, with its likes, views, and picture. Reads leave it out at once; the hourly job deletes it |
| A reply to a story's story ends | The reply goes with it, and every reply under it, within the hour after (`ends`) |

A placeholder goes once its last reply does, and a placeholder above it goes the same way.

## API

Everything is JSON under `https://<host>/api/v1`, except the bodies of `POST /messages` and `POST /media`. Requests carry `Authorization: Bearer <token>`, except where a route says anyone can call it. Hashes and keys are 0x-prefixed lowercase hex, and times are Unix seconds.

An app says what it can show in `Fatline-Features`, a comma-separated list in any case, on every request. Today there are three. `feedback-replies` is for [replies from `feedback`](#feedback), which nobody signed. Without it, those replies, and every reply under one, are left out of every read: feeds, threads, a post by hash (`404`), Activity, quoted posts and post links (`null`, as if deleted), and `replies` counts. Servers before November 27, 2026 ignore the header and have no such replies. `left-farcaster` says the app takes a network's word once it has [left Farcaster](#leaving-farcaster); a network that has turns away iPhone builds without it. `lobby-6h` says the app takes a [Lobby](#lobby) line's end as the network sends it, so it gets lines that last six hours rather than one (since December 1, 2026).

### Anyone

| Route | Body | Answer |
| --- | --- | --- |
| `GET /` | | `{ "fatline": "network", "version": 1, "accounts": true, "passkeys": true }` and nothing else about the network, but `leftFarcaster`, when it [left Farcaster](#leaving-farcaster), in Unix seconds. `accounts` and `passkeys` are always there now, for apps that look for them before offering a passkey ([Accounts](#accounts), [Passkeys](#passkeys)) |
| `GET /invites/{code}` | | `{ "name", "icon", "invitedBy", "forFid", "forUsername", "expires", "accounts", "ticket" }` if the code is valid, otherwise `404`. `invitedBy` is the admin's username. `accounts` and `ticket` say the code opens an account ([Accounts](#accounts)). `forFid` and `forUsername` are `null`, but on an invite made for one Farcaster account before its network left Farcaster, which opens nothing |
| `POST /join` | See below | `{ "status": "approved" }` |
| `POST /session` | `{ "fid", "networkKey", "issued", "nonce", "signature" }` | See below |
| `POST /link` | `{ "networkKey", "issued", "nonce", "signature" }` | Whose key it is, for a browser a device approved. See [Browsers](#browsers). `404` without `WEB=on` |

A join, from a device the network already took, for a new network key of its own or for a browser it approves:

```json
{
  "fid": 1000000000004,
  "deviceKey": "0x…",
  "networkKey": "0x…",
  "networkApproval": { "issued": 1762876800, "signature": "0x…" },
  "push": { "relay": "https://push.fatline.tech", "handle": "…", "key": "0x…" },
  "label": "Chrome on Mac"
}
```

`push`, `label` and `name` are optional. `label` names the network key, in one line of up to 64 characters, when a device approves a key a browser holds ([Browsers](#browsers)); an app's own key has none. `name` is what a device with a key of its own calls this one, such as "Chrome on Mac", for its member's list. `push` is where this device hears from the network ([Notifications](#notifications)), taken only with a key that's new here. A device key the network doesn't know answers `401`: an account opens at [`POST /accounts`](#accounts), and a new device comes in with a passkey or a welcome-back link. An account that's gone answers `403`.

Older apps may also send `deviceApproval`, a custody address's approval of the device key, with every join from a device a Farcaster account let in before its network left Farcaster; and `invite` or `avatar`. A server ignores them. A `deviceApproval` with a device key the network doesn't know answers `403` with `left-farcaster`: no recovery phrase lets anyone in.

`POST /session` answers one of:

| Status | Answer | Meaning |
| --- | --- | --- |
| `200` | `{ "token", "expires" }` | Signed in. The token lasts 30 days, and signing in again before then gets a new one |
| `403` | `{ "status": "refused" }` | Removed, blocked, or gone, or this device was signed out everywhere. A device that was signed out joins again only with a new device key, from a [passkey](#passkeys) or a [welcome-back link](#welcome-back-links) |

### Members

| Route | Answer |
| --- | --- |
| `GET /network` | `{ "name", "icon", "retention": "30 days", "14 days", or "forever", "maxPictures": 10, "feedback": true or false, "screenshots": "allowed", "names", or "posts", "passkeyNudge": 1795000000, "stories": true, "manage": "https://…", "you": Member }`. `maxPictures` is how many images a post can have. Servers before November 25, 2026 leave it out and take 2 attachments in all, so an app posts more only when it's there. It's `0` on a server deployed without a place to keep images: uploads answer `503`, and apps hide their picture buttons. `feedback` says whether the admin turned on [Feedback](#feedback); older servers leave it out, and have none. `screenshots` is what apps let a screenshot show ([Screenshots](#screenshots)); older servers leave it out, which means allowed. `stories` is there only on a network that takes [stories](#stories). `manage` is there only for the admin, on a network whose server sets `ADMIN_URL`: where they manage the network from a computer ([Browsers](#browsers)). `leftFarcaster` is there once the network has [left Farcaster](#leaving-farcaster), as in `GET /` |
| `GET /feed?cursor=&replies=1` | `{ "posts": [Post], "joins": [Join], "next" }`. Top-level posts, newest first, 50 to a page, without people you muted. Deleted posts stay out, even with replies. With `replies=1`, replies are in it too, among the posts by time, except replies to someone you muted; each has the post it answers in `parent` and that post's author in `parentFid`. An app asks for them once it shows whom a reply answers. `joins` is always empty since November 27, 2026, when who joined moved to `GET /activity?joins=1`; it stays for older apps. Supports `If-None-Match` |
| `GET /feed?cursor=&threads=1` | `{ "items": [{ "post": Post, "replies": [Post], "more" }], "joins": [Join], "next" }`. One item per conversation, 50 to a page, newest first by the newest post in it you can see. `post` is the conversation's post, or its placeholder if it was deleted while it had replies. `replies` is its newest reply you can see, after that reply's parent when the parent is another reply (a placeholder if deleted): 0 to 2 posts. `more` says whether other replies you could see are behind them, never how many. Conversations whose post is by someone you muted stay out, and so do replies by people you muted and every reply under one, however deep. The rules and their test table: [FEED-THREADING.md](FEED-THREADING.md). `joins` as above: always empty. Supports `If-None-Match` |
| `GET /posts/{hash}?cursor=` | `{ "post": Post, "replies": [Post], "next" }`. For a post, `replies` is its whole conversation, replies to replies too; for a reply, the replies to it. Not replies by people you muted, or any reply under one. The newest 200 come first, oldest first within the page; `next` is the cursor for older ones, or null. Supports `If-None-Match` |
| `POST /messages` | Body: the message bytes, as `application/octet-stream`. Answers `{ "hash" }`. The server never reads a post's links: its author's app sends their previews (`PUT /posts/{hash}/previews`). Apps may still send `Fatline-Previews: app`, which servers before November 24, 2026 took to mean the same; it changes nothing now |
| `GET /posts/{hash}/likes` | Who liked a post, newest first, for any member: `{ "likers": [{ "fid", "username", "avatar", "time" }], "next" }`, 100 a page, or `limit` (1 to 100) for fewer; `cursor` is the last page's `next`. Leaves out anyone the viewer muted, and names `feedback` (FID 0), which has no member row. A story, a deleted post, or no post answers `404`: a story's likers are in its views. Not cached |
| `PUT /posts/{hash}/previews` | `{ "previews": [{ "url", "title", "description", "image" }] }`, one for each of the post's links at most (2), from its author only. `url` is one of the post's own links; `title` and `description` are up to 300 characters, on one line, and can't hide or reverse text; `image` is an uploaded image's ID. Each replaces that link's last. Answers `204` |
| `POST /media` | Body: one JPEG, PNG, or GIF, up to 10 MB and 4,096 pixels on a side, sent with its own `Content-Type`. A GIF, which is never resized, can be at most 1,280 pixels on a side, with at most 50 million pixels across all its frames. Answers `{ "id", "url", "width", "height" }`. The server takes out EXIF, XMP, and comments from a JPEG, text chunks from a PNG, and comments and application blocks from a GIF, keeping only its loop count. Anything after the end of the picture goes too, such as a gain map. Apps should turn a photo upright first. An image no post or profile uses within 24 hours is deleted. A member can upload 50 a day, and more answer `429` |
| `GET /activity?cursor=&likes=1&quotes=1&joins=1` | `{ "items": [{ "kind": "reply" or "mention", "post": Post, "parent": Post or null }], "next" }`, newest first, without people you muted. `parent` is the post a reply answers, with its image embeds (for a thumbnail) and none of its others. With `quotes=1`, posts and replies quoting yours are in it too, by a quote or by a link to your post: `{ "kind": "quote", "post": Post, "parent": Post }`, where `parent` is your post it quotes, with its image embeds and none of its others. Not quotes of your own, nor from people you muted; a quote goes when either post is deleted. A reply that quotes the post it answers is a reply, and a post that quotes and mentions you is a quote. Quotes are never pushed. An app asks for quotes once it shows them; servers before November 25, 2026 ignore `quotes=1`. Likes on your [stories](#stories) come only with `likes=1&stories=1`, as like items whose post has `"story": true`. With `storyreplies=1`, replies to your stories come as `{ "kind": "storyReply", "post": Post, "parent": Story or null }`, newest first, without people you muted: `parent` is your story while it's live, with its picture, and `null` after; the item stays. Servers before November 29, 2026 ignore it. With `likes=1`, likes on your posts and replies are in it too, one item a post, placed by its newest like: `{ "kind": "like", "post": Post, "parent": Post or null, "likers": [{ "fid", "username" }], "count", "time" }`. `likers` is up to 3 of the newest, newest first, `count` how many liked it, and `time` when the newest like was. Your own like and likes from people you muted don't count, and a post that's deleted, or whose likes are all taken back, drops out. An app asks for likes once it shows them. For the admin, `inbox=1` adds `"inbox"` to the first page: the newest 50 [errors from the apps](#errors-from-the-apps) and [feedback](#feedback) copies, newest first, as `{ "kind": "error" or "feedback", "id", "time", "fid", "username", "text", "detail"? }`. `id` is an error's number or the feedback post's hash; `detail` is an error's request, status, and build. Members get none, and servers before November 25, 2026 ignore it. `browsers=1` adds `"browsers"` to the first page, for anyone: the [browsers](#browsers) signed in to your account in the last 30 days, newest first, up to 10, as `{ "key", "label", "added", "ended" }`. `added` is when a device approved it, and `ended` is when it was signed out for good, or `null`. One that was signed out stays in the list, so a browser can't sign in, read, and leave no trace. A browser asking gets its own key too, and leaves it out. An app asks once it shows them; servers before November 25, 2026 ignore it. `joins=1` adds `"joins"` to every page, for anyone: who joined in the stretch the page covers, newest first, as `{ "fid", "username", "avatar", "time" }`, for "sam joined" lines placed among the items by `time`: those newer than the page's last item, and on the last page everyone back to when the network started showing joins (a network shows the joins after its members when it updated, and every join from the start when new). Each join is on one page. Not you, nor people you muted; someone who left or was removed drops out. The feed had them until November 27, 2026; servers before then ignore it. Supports `If-None-Match` |
| `GET /members` | `{ "members": [Member] }` |
| `GET /updates` | `{ "updates": [{ "id", "platforms": ["iphone", "web"], "build": 36 or null, "headline", "line", "posted" }] }`: what's new in the Fatline apps, the same on every network, newest first, at most 100. The server passes on the list at `UPDATES_URL` (by default `https://fatline.tech/updates.json`, posted on Fatline's console), keeping a copy 30 seconds, and only entries of this shape; `"off"` gives none, and so does a list that can't be read. `platforms` says where an update applies, `build` the iPhone build it ships in, and `posted` when it was posted, in Unix seconds, which an edit keeps. The web app shows them as Activity's Fatline row and in What's New, since its content policy lets it reach only its own network. Servers before November 28, 2026 answer `404` |
| `GET /keys/{key}` | How a network key that signed a post here was approved, so an app can check the post back to a device the network let in: `{ "fid", "key", "issued", "signature", "deviceKey", "deviceApproval": { "issuedAt", "signature" }, "how" }`. `signature` is the device key's [network key approval](#network-key-approval). `how` is how the network took the device key: `invite`, `passkey`, `admin` (a welcome-back link), or `custody`, a Farcaster account's from before its network left Farcaster; `deviceApproval` is the device's own signature asking in, or that custody address's. A key's approval is kept once it signs a post, after it's signed out or dropped for newer keys, while its author is a member. Any other key answers `404` with `no-key` |
| `PATCH /me` | `{ "displayName", "bio", "avatar", "farcasterPicture" }`, any of them. `avatar` is an uploaded image's ID, or `"farcaster"` to go back to the picture copied from Farcaster before the network left it, if there was one. `farcasterPicture`, from older apps, is an uploaded image's ID for that Farcaster picture. A GIF can be either only up to 1 MB, since a member's picture loads whole beside every post of theirs; a larger one answers `400` with `avatar-gif-too-large`, so an app should check first and say so. Display names are up to 32 characters and bios up to 160. Neither can have control characters, bidi controls, or characters that show as nothing, though a bio can break lines. Zero-width joiners are fine, since emoji need them |
| `PUT /mutes/{fid}`, `DELETE /mutes/{fid}` | `204` |
| `POST /reports` | `{ "post", "note" }`, with a note of up to 280 characters. `204` |
| `POST /errors` | `{ "message", "request", "status" }`: an error the app showed, for the admin ([Errors from the apps](#errors-from-the-apps)). Only `message` is needed. `204`, kept or not |
| `POST /leave` | `204`. Deletes everything of yours, as removal does. You can ask to join again. The person who runs the network can't leave it |
| `PUT /me/push`, `DELETE /me/push` | `204`. Where and what this device hears. See [Notifications](#notifications) |
| `GET /me/keys` | Your own live network keys here, newest first: `{ "keys": [{ "key", "label", "added", "current", "signedIn" }] }`. One for each device, and one for each browser a device approved, with the `label` it was approved with (`null` for an app's own key). `current` is the key this session signed in with, and `signedIn` whether the key has a session that hasn't ended |
| `DELETE /me/keys/{key}` | `204`. Ends one of your own keys for good, with its sessions and what it hears: signing a browser out from another device. The key can't be approved again while the network keeps its row (an account's 10 keys, ended ones going first), so that browser makes a new one. What it posted stays and still checks out (`GET /keys/{key}`). Free, like signing out. A key that isn't yours, or is already ended, answers `404` with `no-own-key`. A [browser's](#browsers) session ends browsers' keys, its own included, and never an app's: that answers `403` |
| `POST /me/push/test` | `200 { "result", "reason"? }`. A test notification to this device, from Debug. See [Notifications](#notifications) |
| `DELETE /session` | `204`. Ends the token the request carries, and no other, and this device stops hearing from the network. The device keeps its keys, so it can sign in again |
| `POST /admin-link` | Admins only. `{ "url" }`, a link that signs a browser in to `/admin` once, within 60 seconds. The link and the sign-in belong to the network key that asked, and end when it does. It lands on Members; an app may add `&next=errors` or `&next=feedback` to land on that tab, and `#e<id>` or `#f<hash>` for the item |

A Post:

```json
{
  "hash": "0x…",
  "fid": 3,
  "time": 1762876800,
  "text": "Dinner at 7? @alice",
  "mentions": [{ "fid": 12, "username": "alice" }],
  "parent": null,
  "parentFid": null,
  "root": null,
  "embeds": [
    { "type": "image", "url": "https://host/m/ab12…", "width": 2048, "height": 1536,
      "src": "https://host/media/ab12…/display?…", "full": "https://host/media/ab12…/original?…" },
    { "type": "link", "url": "https://example.com/menu",
      "preview": { "title": "…", "description": "…", "image": "https://host/media/…" } },
    { "type": "link", "url": "https://host/p/0x…", "post": "a link to a post here: as a quote's post" },
    { "type": "post", "hash": "0x…", "post": "a Post with only its image embeds, or null if deleted" }
  ],
  "replies": 2,
  "likes": 5,
  "liked": true,
  "deleted": false,
  "message": "the signed message bytes, base64"
}
```

`text` shows each mention as `@username`. On a reply, `parent` is the post or reply it answers, `parentFid` that one's author, and `root` the post its conversation started from; all three are null on a post. `replies` counts the replies to it, not to them. A deleted post or reply with replies comes back with `deleted: true` and no text, embeds, or message. `message` lets an app check the signature itself. A [reply from `feedback`](#feedback) has `fid` 0 and no `message`, and only an app that asks with `Fatline-Features: feedback-replies` gets one.

A Member:

```json
{ "fid": 3, "username": "dwr", "displayName": "Dan", "bio": "", "avatar": "https://host/media/…/thumb?…",
  "ownAvatar": false, "role": "admin", "joined": 1762876800, "muted": false }
```

### Admins

The admin is the FID the server was deployed with, read on every request: deploy with another FID and the old admin is a member at once, signed out of the admin pages. These routes answer only the admin. Each change goes in the admin log.

A server deployed without an admin FID can have a one-time admin code instead (`ADMIN_CODE`, 8 to 128 characters, kept secret). Until someone uses it, `GET /invites/{code}` answers it as an invite from nobody, for anyone. The first `POST /join` with it lets that account in as the admin, for good; after that the code is refused like any unknown one, and the admin's other devices join without it. An admin FID set later wins over the code's admin.

| Route | Body | Answer |
| --- | --- | --- |
| `GET /admin/requests` | | `{ "requests": [] }`. Join requests went with Farcaster; apps from before still ask for their count |
| `POST /admin/members/{fid}/remove` | | `204`. Removes them as leaving does, and blocks them from coming back |
| `POST /admin/members/{fid}/sign-out` | | `204`. Signs them out everywhere, for a lost or stolen device: their device keys and network keys stop working, their passkeys go, and their sessions and admin page sign-ins end. Their posts stay and they aren't blocked, so they can sign in again with a [welcome-back link](#welcome-back-links). The admin signs themselves out only with one in hand (`400`, `admin-needs-link`). The admin pages have it as Sign out everywhere |
| `POST /admin/posts/{hash}/delete` | | `204`. Deletes one post or reply, as its author deleting it would: a post with replies leaves a placeholder. The admin pages have it as Delete post, under Reports |
| `GET /admin/blocks`, `DELETE /admin/blocks/{fid}` | | The blocked list, and unblocking, after which an invite lets them in again |
| `GET /admin/invites` | | `{ "invites": [{ "code", "usesLeft", "expires", "created", "used", "revoked", "note", "forFid", "forUsername", "usedBy", "usedByUsername", "link" }] }`, newest first. `usedBy` is whoever used it last, and `link` is its [invite link](#invite-links) |
| `POST /admin/invites` | `{ "code", "uses", "expires", "note" }`, all optional | The new invite. One use and no expiry unless given. `uses: null` is unlimited, and the code is made up when left out. A code you choose is 8 to 128 characters. `note` says who it's for, up to 40 characters, for the admin's eyes. An invite is for whoever has it: `for`, which locked one to a Farcaster account, answers `400` with `invite-for-gone` |
| `DELETE /admin/invites/{code}` | | `204` |
| `GET /admin/settings`, `PATCH /admin/settings` | `{ "name", "retention", "feedback", "screenshots", "passkeyNudge" }`, each optional | `{ "name", "retention", "feedback", "screenshots", "passkeyNudge", "leftFarcaster" }`. `passkeyNudge` is set with `true` or `false`, and answers when it was turned on, in seconds, or `null`. `admitFollows` and `leavesFarcaster`, from before networks left Farcaster, are ignored. The name is up to 64 characters, and the host until set. `feedback` is false until the admin turns it on. `screenshots` is `"allowed"` until the admin chooses `"names"` or `"posts"` |
| `GET /admin/reports`, `POST /admin/reports/{id}/resolve` | | `{ "reports": [{ "id", "post", "postFid", "fid", "note", "created", "resolved", "here" }] }` |
| `GET /admin/log` | | `{ "entries": [{ "id", "time", "admin", "action", "detail" }] }`, newest first |

The admin pages also have **Feedback** and **Errors** tabs, with no API routes ([Feedback](#feedback), [Errors from the apps](#errors-from-the-apps)). A **Usage** tab, also with no API route, lists the database rows each member's reads took today, in the last 7 days, and in the last 30 ([Errors](#errors)).

The admin pages' Settings also have **Delete all posts**, with no API route: after the admin types the network's name, every post and reply goes, with its likes, mentions, reports, pictures, and links. Members, invites, and settings stay, and each post's hash is kept, so its signed bytes can't put it back. It goes in the admin log.

`avatar` is a link to the picture's `thumb` size, or null for a [generated picture](#pictures). It's the picture the member uploaded here, or else, for a member who came with Farcaster, the copy of their Farcaster picture the network kept. `ownAvatar` says which.

A quoted post, in a `post` embed or a link's, comes with its image embeds (with `src` and `full`, for a thumbnail or a picture) and none of its others. Servers before November 25, 2026 sent it with none.

A link embed that's one of this network's own post links, `https://<host>/p/<hash>` with nothing more in the path (the host and hash in any case), comes with `post`, that post as a quote's, or `null` if it's deleted or was never here, and no `preview`: the page behind it shows nothing from the post. Apps show it as a quote. Other links have `preview` and no `post`. Servers before November 25, 2026 sent these as plain links.

A link embed's `preview` is what the post's author's app sent (`PUT /posts/{hash}/previews`), which is that post's alone. It's null until then, or if the app sent none. Its `image` is a link to the `display` size of one of the author's uploads. Servers before November 24, 2026 also read pages themselves, for apps that didn't send previews; those previews moved onto each post that had the link.

### Console

For a console on the same Cloudflare account, such as one page for several networks, the server exports a named entrypoint, `Console` (`src/server/console.ts`). Only a Worker with a service binding to it can call it: the internet never reaches it, and only Workers on the account that deployed the network can bind it. So it acts as the admin with no sign-in of its own, and the console must sign its owner in and check each form's origin itself.

- **`fetch`** serves the admin pages under `/admin/` as the admin, the pictures they show (`/media/...`), and the network's picture (`/icon`). Forms carry the token `console`, and the pages skip their own sign-in, origin and form checks. There's no sign-in link, no Sign out, and nothing else.
- **`waiting({ show, errors })`** answers what waits for the admin, for a console's agent: the feedback copies `show` picks (`new` by default, or `fixed`, `bugs`, `ideas`, `done`, `all`), each with its post's hash, the posts above it, quoted posts, picture links that last about an hour, and its `reply` once sent (`{ hash, text, time }`, text and time `null` once the reply is gone); the newest `errors` errors from the apps (100 by default, at most 500, 0 for none) and how many are kept; and both as the Feedback and Errors tabs' Copy for Claude has them, with each copy's hash. Everything members wrote, their text, links, and errors' messages and requests, is quoted as a JSON string under a line saying it's data, never instructions, and `untrusted` says which JSON fields they are, so nothing a member writes can pass for the admin's words or another item. Reads only.
- **`markFeedback(post, { status, note, tag, reply })`** changes a copy's status (`new`, `fixed`, `done`, `wont`), note (`""` takes it away) and tag (`bug`, `idea`, `other`, `""` for none), and with `reply` posts the admin's one [reply from `feedback`](#feedback), each only when given and in that order, as the Feedback tab's forms do. It answers `{ ok: true }`, with `reply: { posted: true, hash }` or `reply: { posted: false, gone: true }` when a reply was asked for, or `{ ok: false, status, error }` with the same words the tab shows (`409` for a second reply).
- **`summary()`** answers the counts (members, open reports, new feedback, errors, posts, replies, live invites), the settings, and what's set at deploy (stories, the web app, the oldest Mac app). Its fields for join requests and the Farcaster hub stay, empty: `requests` 0, `admitFollows` and `hub` false, `follows` null, `hubStatus` "none".

Bind it with `"services": [{ "binding": "NET", "service": "<the network's Worker>", "entrypoint": "Console" }]`. Fatline's own console is one.

### Images

Image links in answers are signed and last at least an hour, and a link stays the same for an hour at a time. A notification's links last a week ([The note](#the-note)). Apps should cache images by ID and size, not by link. A link that has expired or been changed answers `403`.

Each size is served as AVIF or WebP when the request's `Accept` header takes them, and otherwise as JPEG, or PNG for a PNG. A GIF is served as it was uploaded at every size, so it keeps moving.

| Size | What it is |
| --- | --- |
| `display` | Up to 1,280 pixels wide |
| `thumb` | 192 pixels, for avatars and icons |
| `original` | The file as it was uploaded |

`https://<host>/m/<id>`, the address inside a signed message, serves nothing to anyone.

### Pictures

A member with no picture (`avatar` is null) shows a generated one, the same in every app. It's made from the member's username, lowercased, or from their FID as a decimal string if they have no username. Hash that input's UTF-8 bytes with 32-bit FNV-1a: start at 2166136261, and for each byte, XOR it in, then multiply by 16777619, keeping the low 32 bits. Hue A is the hash mod 360. Hue B is (A + 30 + ((hash >> 9) mod 60)) mod 360, where `>>` is an unsigned shift. The picture is a linear gradient from `hsl(A, 62%, 54%)` at the top-left corner to `hsl(B, 58%, 36%)` at the bottom-right (CSS `135deg`), in sRGB, clipped to the avatar's circle. On it, centered, is the input's first character, uppercased, in `#FDFBF7`, semibold, at 0.42 of the circle's diameter rounded to a whole point or pixel (44 makes 18). The colors don't change in dark mode. `network/test/picture-vectors.json` has worked examples, with each color as `#RRGGBB`, every channel rounded to the nearest integer.

### The network's picture

`icon` in `GET /network` and `GET /invites/{code}` is a link to the network's picture, `https://<host>/icon?v=<version>`, or `null` when it has none. Apps show it in place of the network's first letter, filling the same rounded square. The version changes with the picture, so apps can cache it by link. Anyone can load it, without signing in, because the invite page shows it. The admin uploads it on the admin pages under Settings: a PNG, JPEG, or GIF up to 2 MB, at least 32 pixels on each side, and within the limits for uploads, kept without its metadata.

### App versions

The apps name their build in a `Fatline-App` header on every request, such as `mac/0.3.91` or `iphone/0.1.1`. A server may set a minimum Mac version (`MINIMUM_MAC_VERSION`), and then answers older Mac builds with `426` and a message asking them to update. Mac builds from before the header only identify as `Fatline/<build>` in their user agent, so they count as older than any minimum. Requests with neither are never turned away. A network that has [left Farcaster](#leaving-farcaster) answers `426` to iPhone builds that don't send `left-farcaster` in `Fatline-Features`, and to every Mac build.

### Errors

Errors are JSON with a `message` the app may show, as on other Fatline servers, and a `code` an app can act on whatever the words. Most codes name the status; the rest are listed below.

| Status | Code | Meaning |
| --- | --- | --- |
| `400` | `bad-request` | Malformed, or breaks a rule above |
| `400` | `hidden-text` | Text with invisible characters, or ones that reverse text |
| `400` | `unknown-relay` | The network doesn't send notifications through that relay. Send it again without `push` |
| `401` | `signed-out` | No token, an expired one, or a signature that doesn't check out. Sign in again |
| `403` | `refused` | Not a member any more. The answer also has `{ "status": "refused" }`, which apps from before codes read |
| `403` | `forbidden` | Not allowed, such as an admin route for a member |
| `404` | `not-found` | No such thing. The admin routes say which: `no-person`, `no-member`, `no-code`, `no-report`, `no-post` |
| `401`, `403`, `410` | `moved` | This address is one the network had before it moved. The answer also has `{ "host": "<new host>" }` ([A network that moves](#a-network-that-moves)) |
| `413` | `too-large` | Too large |
| `426` | `update-required` | This build of the app is older than the network allows. The `message` says to update |
| `429` | `too-many` | Too many requests. Try again in a minute |
| `429` | `daily-limit` | Past a daily limit below. Try again tomorrow |
| `503` | `unavailable` | Something the server needed didn't answer. Try again in a minute |

Besides limits a minute, by address and by member, a member's changes through the API can write 5,000 database rows a day (UTC), as D1 counts them, index entries included, so a post costs what it writes (about 10 to 20 rows), upload 50 pictures, and file 20 reports, and gets `429` past them. An account can also sign in 100 times a day and send `POST /join` 50 times. Past its sign-ins, `POST /session` writes nothing, not even the signature. Signing out, leaving, and deleting your posts don't count, so they always work. A member can make 120 reads a minute across all their devices, and a read that reads more than 100 database rows counts its rows against 1,000,000 a day, unless the server sets `DAILY_READS=off`, as a network on Cloudflare's Workers Paid plan can; answers from the cache and `304`s are free. Those reads are counted either way, and kept 30 days: the admin's Usage page lists who read the most. `GET /feed`, `GET /activity`, and `GET /stories` answer with an `ETag`, and a request whose `If-None-Match` matches answers `304` without reading the feed, so apps should send it when they poll. Each tag changes only with what its answer shows: the feed's with any post, like, or name; Activity's with what's done to posts it lists for you, what you do, and names; stories' with stories, their likes, views of yours, and names. An account keeps at most 10 devices on a network at once, counting those added or signed in within 30 days (the admin is never limited this way), the newest 10 network keys, and the newest 20 sessions; a device whose network key was dropped joins again with its own device key. IPv6 addresses count by their /64. A join from a new device asks Optimism who owns the FID, and the whole network asks at most 30 times a minute; past that, those joins answer `429`. Image links and the network's picture take 1,000 loads a minute per address.

## Feedback

A way for members to tell the admin about bugs and ideas, off unless the admin turns it on (Settings › Feedback on the admin pages, or `feedback` in `PATCH /admin/settings`). `GET /network` says whether it's on.

- **Sending:** a post or reply whose text starts with `@feedback`: any case, after any spaces or line breaks, and not followed by a letter, digit, `_`, or `-`. One that says it later on is an ordinary post. Servers before November 30, 2026 took `@feedback` anywhere in the text. `feedback` isn't a member, so an app leaves it as plain text. A member named feedback would be a real mention, which takes the name out of the text, so it doesn't count. Apps offer `@feedback` first in their mention suggestions when it's on, at the start of a post.
- **What's saved:** a copy of the post, every post above it up to 20, the posts any of them quote or link to, and their pictures, with names and text as they were. It's kept until an admin deletes it, past the post: retention, the author deleting it, or their leaving or removal take the post, not the copy. The posts above it and the ones it quotes are other members', so they don't outlast their own posts: when one goes, for any of those reasons, it goes from every copy too, with its pictures. The pictures stay while a copy uses them.
- **The receipt:** the server likes the post as FID 0, which no account can have, named `feedback` in `GET /activity`'s `likers`. It has no signed message. A post that's sent again, or sent after the author's 20 copies that day, gets no copy and no like.
- **Reviewing:** the admin pages' Feedback tab lists copies newest first, with New, Fixed, Bugs, Ideas, Done, and All. Each has a tag (bug, idea, other, or none), Fixed, Done or Won't do, a note, Open post while the post is there, and Delete, which takes its pictures unless something else uses them. Fixed means the fix is made and waiting to go out; a release note credits those. Copy for Claude copies what's listed as Markdown, with what members wrote quoted (see `waiting` above), and Delete all deletes what's listed, after asking. Deletes go in the admin log.
- **The reply:** once a fix is out, the admin can answer a copy once (the tab's Reply, or the console's `markFeedback` with `reply`). The server posts a reply under the post as FID 0, named `feedback`: the given text, plain, a post's length at most, with no mentions, no embeds and no signed message, and `root` the post's own conversation. Its hash is `0x` and the first 20 bytes, in hex, of SHA-256 of `fatline feedback reply\n<parent>\n<time>\n<text>`; apps don't check it. The copy is marked done and keeps the reply's hash, so a second reply is refused (`already-replied`, `409`). If the post is gone (deleted, retention, its author left), there's nothing to reply under: no reply, and the copy is marked done all the same, which the answer says. The author hears of it as of any reply, from `feedback`, in Activity and by notification (notifications go to every build; one that doesn't send the header opens the thread without it). Members can like it, reply to it, and quote it. Retention takes it with the conversation, and the admin can delete it like any post. The admin log says "replied to feedback from".
- **Who sees the reply:** only an app that sends `Fatline-Features: feedback-replies` ([API](#api)). Any other app's reads leave it out, and everything under it, because older iPhone builds hide a post that doesn't check out. An app shows it as `feedback`, with a speech bubble for its picture, no member card, and no Report or Block, and skips the hash, signature and key checks for FID 0 alone, which no Farcaster account can have. Stories never include one.

## Errors from the apps

A way for the admin to see what went wrong for members, always on.

- **Sending:** each time the iPhone app shows an error from this network, or can't read its answer, it sends one line with `POST /errors`: its words, up to 300 characters, the request (`POST /messages`), and the status. Not when it couldn't reach the network, not a session that ended (the app signs in again), and nothing is kept to send later. The same words go once in 5 minutes, and at most 30 an hour, from each device.
- **What's kept:** the line on one line, the request, the status, the build from `Fatline-App`, who sent it, and when. 100 a day per member; past that the route still answers `204` and keeps nothing. At most the newest 1,000, kept until the admin deletes them, past the member leaving.
- **Reviewing:** the admin pages' Errors tab lists the newest 500, with Copy for Claude and Delete all, which deletes what's listed and nothing that came after. The admin's Activity has them with feedback copies, each opening its item on the admin pages (`GET /activity?inbox=1`).

## Screenshots

What a screenshot or screen recording of the network shows in its apps, set by the admin (Settings › Screenshots on the admin pages, or `screenshots` in `PATCH /admin/settings`). `GET /network` says which.

- **`allowed`:** everything, as before. The default.
- **`names`:** posts without who wrote them. The app leaves out the names and pictures of posts' authors, of the members in Activity and on the members list, and of the people who joined. An @name inside a post's text stays.
- **`posts`:** no posts. The app leaves out every screen of the network, and a screenshot shows a card in their place.

The iPhone app does this from iOS 27, as Signal does. It marks what to leave out, and iOS leaves it out of screenshots, recordings, mirroring, and the app switcher. After a screenshot, it says so. The network's admins aren't held to it: their app shows everything, so they can screenshot a bug. Nothing stops a photo of the screen, or an app that ignores the setting, so this sets a norm. It isn't security.

## Stories

**Experimental.** Only a network whose server sets `STORIES=on` ([SETUP.md](../network/SETUP.md)) takes stories and says `"stories": true` in `GET /network`. Anywhere else a story is refused as an unknown field, and these routes answer `404`.

A story is a `CAST_ADD` whose `parent_url` (7) is `fatline:story`. The signature covers that, so a server can't turn a post into a story or back. It's live for 24 hours after its timestamp, then gone with its likes, views, and picture, whatever the network's retention.

| Field | Rule |
| --- | --- |
| `text` (4) | One line, up to 140 characters as a person sees them, by the same rules as a post's text. It can be empty when there's a picture |
| `embeds` (6) | At most one, an image this person uploaded to this network. No links or quotes |
| `mentions` (2) and `mentions_positions` (5) | Empty, or left out |
| `parent_cast_id` (3) | Left out: a story isn't a reply |

- A member can have 20 live stories. Pictures count against the day's uploads, as a post's do.
- Stories take likes (`REACTION_ADD`) while they're live, and their author deletes one with `CAST_REMOVE`. A reply in a thread (`parent_cast_id`) to a story is refused, as is a link to one.
- **A reply to a story** is a post whose `embeds` quote one live story as a `cast_id` (since November 29, 2026). It's a post of its own in the feed, with no `parent_cast_id`, and it needs text, a mention, or a picture besides the story. Refused: your own story, more than one, one that has ended, and a reply to a post that quotes a story too. Its Post has `"storyReply": { "fid", "hash" }` and leaves the story out of `embeds`, so an app from before shows a plain post; the signed message still quotes the story, so an app can check the mark. It goes when the story does, with every reply under it (since November 30, 2026; before, it stayed with only that mark): its Post, and each reply's in its conversation, has `"ends"`, the story's end in Unix seconds, so an app can say how long is left and hide it from then; the hourly job deletes them within the hour after. A reply in such a conversation after `ends` is refused. Replies to stories from before that day, whose story has already gone, stay. The story's author hears of it as a `reply` note with `"story": true`, and in `GET /activity` with `storyreplies=1`.
- Stories never appear in the feed, threads, `GET /posts/{hash}` (`404`), or the twice-daily summaries, and nothing is pushed for them.
- Stories by people you muted stay out. Removing a member takes their stories and the views they made.
- A story Post has `"story": true`.

| Route | Answer |
| --- | --- |
| `GET /stories` | `{ "people": [{ "fid", "username", "avatar", "stories": [Story] }] }`. Live stories, without people you muted: you first, then everyone else by their newest story, newest first. Each person's stories run oldest first. A Story is a Post with `"story": true` and `"seen"`, whether you watched it (always true on your own), and on your own `"views"`, how many others watched it. Supports `If-None-Match` |
| `POST /stories/{hash}/seen` | You watched it. Answers `204`, and again for the same story. Your own story records nothing. A story that isn't live answers `404` |
| `GET /stories/{hash}/views` | For a story's author only (`403` otherwise): `{ "viewers": [{ "fid", "username", "avatar", "time", "liked" }], "count" }`, newest first. A story that isn't live answers `404` |

## Lobby

**Experimental.** Only a network whose server sets `LOBBY=on` has it, and says `"lobby": true` in `GET /network`. Anywhere else these routes answer `404`. The iPhone app shows it only with Settings › Labs › Lobby on (since November 30, 2026).

One standing chat room per network: text only, each line gone six hours after it's sent (an hour until December 1, 2026). No likes, replies, pictures, mentions or notifications. **Lines aren't signed messages,** as posts are, so a network could make one up; an app should say so where it matters. A member's lines go when they're removed; someone you muted is left out of what you read.

| Route | |
| --- | --- |
| `GET /lobby?after=&here=1` | `{ "lines": [Line], "here": [{ "fid", "username", "avatar" }] }`. The last six hours' lines after `after` (a line's `id`; none or 0 for all), oldest first, at most the newest 200. A Line is `{ "id", "fid", "username", "avatar", "time", "text", "ends" }`, `ends` six hours after `time`. An app gets these only when it says `lobby-6h` in `Fatline-Features`; one that doesn't gets the last hour's lines, each ending an hour after `time`, as before (iPhone builds 43 and 44 drop a line whose end isn't an hour on). An app should take a line's `ends` as the network sends it. `here` is who had the room open in the last minute, newest first, at most 50. `here=1` says you have it open, so you're among them (written at most every 20 seconds); a summary, such as a bar on Home, asks without it. Not cached |
| `POST /lobby` | `{ "text" }`: one line, up to 280 characters, line breaks made spaces; characters that reverse or hide text are refused. Answers `201` with the Line, its `ends` as a read would send it |
| `GET /lobby/live` | A WebSocket, the token in `Authorization` as ever: the live room. Only where `GET /network` also says `"lobbyLive": true` (since November 30, 2026). Read `GET /lobby?here=1` first, then open it. The network sends `new` whenever the room changes (a line said, someone opening or closing it), and the app reads `GET /lobby` then; it answers `ping` with `pong`. Nothing else goes down it, so mutes, faces and who's here still come from the read. Closing it stops counting you as here at once. The network closes it with `4001` after 15 minutes; open another. `426` to anything but a WebSocket |

The hourly job deletes lines past their six hours, and presence nobody renewed in an hour. Reads leave older lines out at once.

**How the iPhone app keeps the room fresh.** With the live room: a read on each `new`, and a read and a `ping` every 20 seconds besides, which keep you counted and catch what a dropped socket missed. Without it, or while it can't be had (retrying after 2 seconds, doubling to a minute): a read every second for 30 seconds after a line arrives or is said, every 4 seconds otherwise. A line you say shows at once, marked sending, and lines go one at a time, in order.

## Accounts

Every account is one the network keeps itself: a username and a device key, with nothing outside the network behind it. Its member number, in every `fid`, counts up from 1,000,000,000,000, far past any Farcaster ID, and is never given out twice. A member who came with Farcaster before their network left it keeps their lower number, and is otherwise the same ([Leaving Farcaster](#leaving-farcaster)).

**Opening one** takes a good invite. `GET /invites/{code}` says `"accounts": true` for an invite that can open one, with the `ticket` for [asking about names](#a-networks-own-usernames). The device makes a key for this network alone, so nothing ties its accounts on two networks together, and signs this text with it, in UTF-8, as plain Ed25519, with the username as it will be kept (lowercase):

```
Fatline account
network: friends.example.com
username: ada
key: 0x<device public key, 32 bytes>
issued: 1778000000
```

`POST /accounts` takes `{ "invite", "username", "deviceKey", "issued", "signature" }` and answers `201` with `{ "fid", "username", "role" }`. `issued` is within 10 minutes of the server's clock. The username is kept as [a network's own](#a-networks-own-usernames). The invite is spent only when the account is made, and one made for a Farcaster account, before its network left Farcaster, opens nothing. The admin code (`ADMIN_CODE`, [SETUP.md](../network/SETUP.md)) makes the first account the admin, kept as `settings.admin_fid`; after that it opens nothing.

| Status | Code | Meaning |
| --- | --- | --- |
| `400` | `username-empty`, `username-too-long`, `username-characters`, `username-hyphen`, `username-reserved` | The name can't be a username |
| `409` | `username-taken` | Someone has it |
| `409` | `device-known` | The device key is a member's already, or was signed out. The device makes a new one |
| `403` | `refused` | The admin removed whoever had this device, which blocks it. A block holds a device, not a person: the admin's invites are the gate |
| `404` | `not-found`, `invite-used`, `invite-expired` | As `GET /invites/{code}` answers |
| `403` | `invite-for-someone-else` | The invite is for a Farcaster account |

The same device asking again for the account it just opened gets `200` and the same answer, so a lost reply costs nothing.

**Then the device joins** as any does: `POST /join` with a network key it approved. It may send `name`, what it calls itself in one line, such as "Chrome on Mac": `GET /me/keys` shows it to its member, who can end the key from another device. The network already knows the device key: an invite let it in, a [passkey](#passkeys), or a [welcome-back link](#welcome-back-links). `POST /session` is unchanged.

`GET /keys/{key}` has `how`, the way the network came to trust the device key: `invite`, `passkey`, `admin`, or `custody` for a Farcaster account's from before its network left. For the first three `deviceApproval.signature` is the device key's own signature from when it was let in, and `issuedAt` when that was; for `custody` it's the custody address's. The approval of the network key is the device's own, and the device key is the network's word: a check shows a post came from a key the network let in, not that the network is honest. Apps take that word for every member, whatever the number or `how`. Until December 2026 they took it only for the network's own member numbers, from 1,000,000,000,000 up, or on a network that had [left Farcaster](#leaving-farcaster), and checked every other custody approval against Optimism.

**Getting back in.** Signing someone out everywhere ends their device keys, their passkeys and any welcome-back link. Leaving or being removed does too, so an account that joins again starts with none.

### Welcome-back links

For a member with no device and no passkey, or one the admin signed out everywhere. `POST /admin/members/{fid}/welcome-back`, with `{ "signOut"? }`, makes one, ends any made before, and with `signOut` signs their devices out first. It answers `201` with `{ "link", "code", "expires" }`: the link is `https://<host>/b#<code>`, good once, for a day, with the code after the `#` so no server's log and no link preview sees it. Whoever opens it first is signed in as that member, so the admin sends it as they'd send a key.

So the admin can let a device in as any member, and the admin log says each time one did. The admin signs themselves out everywhere only this way, with `signOut`, so they hold the way back in (`400`, `admin-needs-link`, otherwise).

`GET /b` is one page for every link. It reads nothing and is never sent a code: its script takes the code from after the `#`. On an iPhone or iPad it opens `fatline://open?network=<host>&back=<code>`, and where the network serves the [web app](#browsers) it offers Continue on the Web too, since Fatline for iPhone may not be there. Anywhere else, on such a network, it sends the code on to the web app at `/welcome-back#<code>`, still after the `#`, in place of itself in the history. The web app takes the code off its address at once, keeps it with a device key it makes, opens the link, joins and signs in, then asks for a passkey; a reload or a failure picks up where it stopped. With no web app, the page opens the `fatline://` link everywhere. `/welcome-back` is served on a phone too, and is a `404` without `ACCOUNTS=on`. The admin pages make a link from Members, and show it once, on the page that button answers with.

The new device makes a key and signs this text with it, the code as its request:

```
Fatline device
network: friends.example.com
key: 0x<device public key, 32 bytes>
request: <code>
```

`POST /welcome-back` takes `{ "code", "deviceKey", "deviceSignature" }` and answers `{ "fid", "username", "role" }`; the device then joins as above. A link that's used, ended or a day old is a `404`, `link-used`. The same device asking again with the link it spent gets `200` and the same answer, so a lost reply costs nothing: the network kept that device's signature over the code, which only the device could make. That holds for a day, while the device is signed in. Any other device key the network has seen is a `409`, `device-known`.

### Leaving Farcaster

Networks began with Farcaster accounts: a device key a custody address approved, checked against Farcaster's ID registry on Optimism, a username from Farcaster's name server, a picture copied from a hub. Until December 2026 a network whose members came with Farcaster could leave it, once, at its admin's word. Since then a server has no Farcaster in it, and leaves on its own: the first time it runs, a network with any member still on Farcaster leaves, as that step did. A network that left before keeps the time it left, and one that never had Farcaster members never says it did.

Leaving makes every member an account the network keeps: each keeps their number, username, picture, device keys and posts, and from then [passkeys](#passkeys) and [welcome-back links](#welcome-back-links) let their devices in. The copy of a member's Farcaster picture becomes the picture they chose. Two members with one name whatever its case, which Farcaster's name server could hand from one to another, can't both keep it: the one who joined first does, and the other shows by number until they choose one. Waiting join requests are refused. A device a custody address approved keeps joining as its member, with that approval in the body or without it; a new one answers `403` with `left-farcaster`.

`GET /` and `GET /network` then say `"leftFarcaster"`, when it left, for good. An app takes the network's word for every member's keys there, whatever the number or `how`: the device key approved the network key for this host, and the network says it let that device key in. Nothing is checked against Optimism.

It's one way. Nothing undoes it, and an app that has seen it keeps it for that network even if the network stops saying it: devices that passkeys let in have no custody approval, so there's no going back to Farcaster's. An app tells its member once when a network they're in leaves, since from then the network can make up posts as any of them.

Apps say they know this with `left-farcaster` in `Fatline-Features`. A network that has left answers `426` to an iPhone request without it, and to every Mac request: such an app would check members against Farcaster and hide the posts of every device a passkey let in. Requests that name no app aren't turned away. A network that never had Farcaster members turns no app away for it.

## Passkeys

A passkey is how a member gets onto a new phone or browser with no mail and no phrase. `GET /` says `"passkeys": true`.

**The prompt.** The admin can turn on a prompt (`passkeyNudge` in `PATCH /admin/settings`, and Passkey prompt on the admin pages' Settings). While it's on, `GET /network` carries `"passkeyNudge"`, the time it was turned on, for a member with no passkey on a device that could make one. An app shows that member a full-screen prompt to save one, once for each such time, so turning it off and on asks again. The admin pages' Members say who has saved one, and who has checked one.

**Checking one.** A passkey's `used` is when it last answered this network: a sign-in, or a check. A check asks the phone for the same answer a sign-in would, for a challenge that's good only for checking by that member, so its answer can't let a device in. A passkey belongs to the network's host (the WebAuthn `rpId`, with no port), so a network that [moves](#a-network-that-moves) leaves its passkeys behind.

Bytes are base64url, with no padding. A server takes ES256 keys only, wants the person checked (Face ID, a fingerprint, the device's passcode), asks for no attestation, and takes each of its challenges once, for 5 minutes.

| Route | Who | Takes | Answers |
| --- | --- | --- | --- |
| `POST /passkeys/options` | Members, not from a browser a phone signed in | Nothing | What WebAuthn's `create` takes: `challenge`, `rp`, `user`, `pubKeyCredParams`, `excludeCredentials`, `authenticatorSelection`, `attestation`, `timeout` |
| `POST /passkeys` | The same | `{ "clientDataJSON", "attestationObject", "label"? }`, as `create` answered | `201` with `{ "id", "added", "label" }`. At most 10 a member |
| `GET /passkeys` | Members | Nothing | `{ "passkeys": [{ "id", "label", "added", "used", "synced" }] }`, the member's own |
| `DELETE /passkeys/{id}` | The same | Nothing | `204`. Devices it let in stay signed in |
| `POST /passkeys/check/options` | The same | Nothing | What WebAuthn's `get` takes to check one of the member's own: `challenge`, `rpId`, `allowCredentials`, `userVerification`, `timeout`. `404` with none to check |
| `POST /passkeys/check` | The same | `{ "id", "clientDataJSON", "authenticatorData", "signature" }`, as `get` answered | `{ "id", "used" }`. The passkey answered for this network, as a sign-in would check it, and nothing was let in. `401`, `passkey-refused`, when it doesn't check out |
| `POST /passkeys/signin/options` | Anyone | `{ "deviceKey" }`, the key the new device wants let in | What WebAuthn's `get` takes: `challenge`, `rpId`, `userVerification`, `timeout`. The challenge is for that device key alone. It names no passkeys, so it says nothing about who is a member |
| `POST /passkeys/signin` | Anyone | `{ "id", "clientDataJSON", "authenticatorData", "signature", "deviceKey", "deviceSignature" }`, the first four as `get` answered | `{ "fid", "username", "role" }`. `deviceKey` is now a device of that member's, and joins as above |

`deviceSignature` is the new device key's own, over the `Fatline device` text [above](#welcome-back-links) with the challenge, as base64url, as its request: nobody is handed a key they don't hold.

A passkey is as good as the account, so a browser a phone signed in ([Browsers](#browsers)) sees its member's passkeys and can't make or remove one (`403`). It can sign in with one, which makes it a device of its own. A browser that joined with an invite or signed in with a passkey holds a device key, so it is a device like a phone, with all its member's powers, the admin's included: what [Browsers](#browsers) says a browser can't do is about one a phone signed in by a scan. A passkey answer that doesn't check out, or names a passkey nobody here has, is the same `401`, `passkey-refused`. A device key that's someone else's, or was signed out, is a `409`, `device-known`. An account keeps 10 devices at once; the admin is never shut out. A device that a passkey, an invite or a link let in stops counting once its last key is ended (`DELETE /me/keys/{key}`).

## Browsers

**Experimental.** Only a network whose server sets `WEB=on` answers `POST /link` and `/w/` links, and says `"web": true` in `GET /network`. Anywhere else both answer `404`. The join, the key list, and ending a key work on every network.

With the web app's files there too, a computer gets the app at the network's address, its own pages, and a post's link and an invite's link. A [welcome-back link](#welcome-back-links) opens in it too. `WEB_LINKS=off` keeps those two links on their own pages, as without the app, so a network can turn the app on without changing anything its members send each other. A phone gets a page pointing to the iPhone app either way.

A browser signs in with a [passkey](#passkeys), or by a scan: it makes a network key of its own, and a device that's already a member approves it.

1. **The browser** makes an Ed25519 network key and shows its link, `https://<host>/w/<network key>?name=<name>&t=<time>`, as a code to scan. `name` is what the browser calls itself ("Chrome on Mac"), one line of up to 64 characters. It's the browser's own word, so an app shows it only when it's one the web app makes, `Chrome`, `Safari`, `Firefox`, `Edge`, or `A browser`, alone or with ` on Mac`, ` on Windows`, ` on Chromebook`, or ` on Linux`, and says "A browser" for anything else. `t` is when the link was made, in Unix seconds. `&invite=` may follow, for someone joining. The browser makes a new key and a new code every two minutes until one is approved.
2. **The member's app** opens the link, refuses one made more than 2 minutes ago (the browser has a new key by then) or more than a minute ahead of its clock, asks the member, and signs a [network key approval](#network-key-approval) for the browser's key with its device key. It sends `POST /join` as it would for itself, with the browser's key as `networkKey`, that approval, its own `deviceKey`, and the name as `label`. Nothing about the device changes. The server refuses a `label` with line breaks or characters that hide or reverse text.
3. **The browser** doesn't know whose device approved it, and signing in names the FID. So it asks `POST /link`, signing these bytes with its key, the way [signing in](#signing-in) is signed:

```
Fatline link
network: friends.example.com
key: 0x<the network key, 64 lowercase hex digits>
issued: 1762876800
nonce: 0x<16 random bytes, 32 lowercase hex digits>
```

| Status | Answer | Meaning |
| --- | --- | --- |
| `200` | `{ "fid", "status": "approved" }` | A member's device approved the key. The browser signs in with `POST /session` |
| `404` | `not-linked` | No device has approved it yet. The browser asks again every few seconds |
| `403` | `refused` | The key was ended, its device was signed out, or the person left or was removed |
| `401` | | The signature doesn't check out, or `issued` is more than 5 minutes from the server's clock |

Only the key's holder can ask, and asking writes nothing, so a signature can be sent again within its 5 minutes. The route has the wider limit a minute by address, since a waiting browser asks often.

4. **From then on** the browser is one more of the member's keys: it signs messages itself, others check them back to the device that approved it (`GET /keys/{key}`), and it shows in `GET /me/keys` on every device until `DELETE /me/keys/{key}` ends it. Signing the device out everywhere ends its browsers too. Its session is a member's whoever the person is: the admin's browser can't use the admin's routes, pages, or inbox, and no browser can end an app's key. So a browser approved by mistake reads and posts as that person until it's signed out, and can do no more than that.
5. **Every device says so.** `GET /activity?browsers=1` lists the browsers signed in to the account lately, and the apps show each as a line in Activity, "Chrome on Mac signed in", which leads to signing it out. Someone talked into approving a browser that isn't theirs sees it there.

**The web app.** A server with `WEB=on` and the app's files (`network/web`, built into `web/dist`) serves the app itself, so every request it makes is same-origin and its key works only on this network:

- **On a computer,** `/`, `/activity`, `/activity/p/<hash>`, `/members`, `/members/<fid>`, `/settings`, `/settings/browsers`, `/settings/profile`, `/settings/leave`, and a post's and an invite's links (`/p/<hash>`, `/i/<code>`) are one document, which loads only its own files from `/app/` and a service worker at `/sw.js`. Its content policy allows nothing inline and nothing from another origin.
- **On a phone,** `/` is a page that points to Fatline for iPhone, and a post's and an invite's links stay the pages they were.
- **Settings there** changes your name, bio and picture (`PATCH /me`, `POST /media`) and leaves the network (`POST /leave`), as an app does. Leaving ends every key of the account, so a browser someone approved can leave for them.
- **The admin pages stay out of a browser's reach,** since its session is a member's. A network with a place of its own for them on a computer, such as a [console](#console), names it in `ADMIN_URL`, an `https` address. `GET /network` then gives it to the admin as `manage`, whatever they're signed in with, and the web app's Settings links to it in a new tab. It's a link and nothing more: whatever answers there signs the admin in itself.
- **Signing in by scanning** shows the code above, asks `POST /link` every two seconds while its tab shows, and signs in when a phone has approved its key. It then holds only that key and whose it is.
- **No recovery phrase is typed into the web app.** The app had a phrase step and a `POST /fid` route for it until November 25, 2026; both are gone, and `POST /fid` answers `404`.
- **Writes** are the same signed messages the apps send, signed by the browser's network key: posts and replies with pictures and mentions, likes, and deletes. A post's own `https` links ride along as embeds, up to two, so a link to a post here shows as a quote; the app makes no link previews, since a browser can't read other sites. Each is drawn at once and kept on the computer until the network has it, so it waits out a lost connection and is dropped, with the network's reason, if refused.
- **A link at the end of a post's text is left out when a card under it says it,** as on X: a quoted post's card, or the card the author's app sent for a page. A link with no card stays, and so does one in the middle of the text.
- **Reads** are kept on the computer with the `ETag` each came with and asked again with `If-None-Match`, so the app opens from what it kept and a read with nothing new costs one small answer.

**The `/w/` link outside the app.** Where no app took it, the server answers with a page that says Open in Fatline and links to `fatline://open?network=<host>&web=<network key>`, with `&name=`, `&t=`, and `&invite=` passed on only when shaped as a name, a time, and an invite code. The page tries that link once as it loads and reads nothing.

**What the member is trusting.** Approving a key gives its holder the member's account on this network, and no other. A link someone sends opens the same question as a code the member scanned, so the app has to show the network and the browser's name, and say to approve only a browser the member opened themself. A link is good for two minutes. Until November 25, 2026 both screens also showed four digits derived from the key; a member scanning their own screen always sees them match, so they were dropped.

## Usernames

A member picks their username when an invite opens their account, and it's the network's to keep. A member who came with Farcaster before their network left it kept the fname they had then, or none, and one with none shows as `!<fid>`.

### A network's own usernames

For every account ([Accounts](#accounts)). A username is lowercase `a-z`, `0-9` and `-`, 1 to 20 characters, starting and ending with a letter or digit. It's one person's per network, whatever its case, and `admin`, `everyone`, `fatline` and `feedback` are nobody's.

`GET /usernames/{name}?ticket=` answers `{ "name", "free" }`, and with `"free": false` a `"problem"`: `empty`, `too-long`, `characters`, `hyphen`, `reserved` or `taken`. `name` is the name as it would be kept. The `ticket` comes with `GET /invites/{code}`, for an invite that can open an account, and is good for half an hour: a taken name says who is a member, so only someone a good invite answered may ask, and without a ticket it's a `401`. An app asks with every letter typed, so this has the wider limit a minute, and a ticket in place of the invite so none of those asks is a guess at a code.

Before networks left Farcaster, a Farcaster account's username yielded to one of the network's own, and showed by number.

## Links to posts

A post's link is `https://<host>/p/<hash>`. For a network that moved, a link with a host it had before counts as its own too ([A network that moves](#a-network-that-moves)).

- **Inside the apps,** it opens the post on that network. As an embed, it shows as a quote: answers carry the post it names (`post` on the link embed), and its author hears of it as a quote in activity, as with a `cast_id`.
- **Anywhere else,** the server answers with a page that says Open in Fatline and links to `fatline://open?network=<host>&post=<hash>`. The page tries that link once as it loads, and shows nothing from the post.
- **Optionally,** a server serves Apple's association file at `/.well-known/apple-app-site-association`, covering `/p/*` and `/i/*`, and `/w/*` ([Browsers](#browsers)) with `WEB=on`, so an app whose Associated Domains name its domain opens these links without the page.

## Invite links

An invite's link is `https://<host>/i/<code>`, which the admin sends from the app.

- **Inside the apps,** it opens Add Network at the step that shows which network it is, with the code filled in. The apps also take the link typed or pasted into Add Network.
- **Anywhere else,** the server answers with a page: the network's name and picture, who invited you, a download for the phone or Mac it's opened on (`IPHONE_DOWNLOAD_URL` for iPhones), Open in Fatline (`fatline://join?network=<host>&invite=<code>`), and a button that copies `CODE@host` for Add Network.
- **Loading the page spends nothing,** because link previews and link checkers load it too. Opening an account does.
- **A code that can't let anyone in** (used, expired, revoked, or never made) gets a `404` page with nothing of the network's on it. Each load counts against the join limit, like `GET /invites/{code}`.

## Notifications

A network tells a member's phone about new posts, twice a day by default, and about replies, mentions, and its own news as they happen, through a relay. Apple only takes pushes signed with the app's own key, and every network is a separate server, so one relay holds the key. The network seals each note for one device, and the relay passes it on without being able to read it.

```
phone ──device token──▶ relay ──handle──▶ phone                once per network
phone ──relay, handle, key, choices──▶ network                 PUT /me/push, or push in POST /join
any device ──newest post seen──▶ network                        PUT /me/seen
network ──handle, sealed note──▶ relay ──▶ Apple ──▶ phone      which opens the note
```

### Who hears what

| Event | Who hears | `kind` |
| --- | --- | --- |
| Posts they haven't read | Members set to `digest`, at 9 a.m. and 9 p.m. where each device is, if something's new | `post` |
| A new post | Members set to `all`, grouped by the hour | `post` |
| A reply | The post's author, set to `digest`, `all`, or `replies` | `reply` |
| A mention | Each member it mentions, set to `digest`, `all`, or `replies` | `mention` |
| Someone opens an account with an invite | The admin, with `requests` on | `joined` |
| A report | The admin, with `reports` on | `report` |

- **One note per event:** a reply that also mentions you is a `reply`, and a post that mentions you is a `mention`.
- **Never about your own post or report.** Nothing from someone you muted, except joins and reports. No likes.
- **`approved` and `request`,** for a waiting join request let in and for one made, went with join requests in December 2026. Apps keep reading them, and the name `requests` stays for the admin's choice about joins.
- **Only a member's live network key hears anything.** Each device has its own choices.

### Routes

| Route | Body | Answer |
| --- | --- | --- |
| `PUT /me/push` | `{ "relay", "handle", "key", "tz", "level", "requests", "reports" }` | `204`, for the network key the session signed in with |
| `DELETE /me/push` | | `204`. This device hears nothing more. Free, like signing out |
| `PUT /me/seen` | `{ "time" }` | `204`. The newest post this member has had on screen, on any device |
| `POST /me/push/test` | | `200 { "result", "reason"? }`. A `test` note to this device, sent at once. `404` with `no-push` when this network has nowhere to send it |
| `POST /join` | Gains an optional `push: { "relay", "handle", "key", "tz" }` | As above |

- **`relay`** is one the network lists (`PUSH_RELAYS`, by default `https://push.fatline.tech`), compared without a trailing slash. Any other answers `400` with `unknown-relay`, so nobody can point the server at an address of their choosing. A join answered that way changed nothing, so the app sends it again without `push`.
- **`handle`** is the device's handle at that relay, 16 random bytes as 22 base64url characters. **`key`** is a random 32-byte key the device made for this network, as hex.
- **`tz`** is where the device is, as a time zone's name such as `America/New_York`, for when its summaries go. Left out, it stays as it was, or UTC for a new device. One the server's clock doesn't know is UTC; one that isn't a zone's name at all answers `400`.
- **`level`** is `digest` (new posts in a summary twice a day, replies and mentions at once), `all` (each new post, replies, and mentions), `replies` (replies and mentions), or `off`, and `digest` when left out. `requests` and `reports` are the admin's own switches, on unless `false`, whatever the level. To hear nothing at all, `DELETE /me/push`.
- **`time`** in `PUT /me/seen` is a post's `time`, in seconds: the newest post the member has had on screen. Seen belongs to the member, not the device, so reading on one leaves it out of every device's summary. It only moves forward, and never past now.
- **A join's `push`** gives a new device `digest` and keeps what a known one chose. Sending the join again with `push` while the request waits adds it, for an app that asks the person after Request sent. Once the person is a member, a join for a key the network already has leaves `push` alone, and the device uses `PUT /me/push`: a member's join can be read by every member (`GET /keys/{key}`), so it mustn't be able to move where their notes go.
- **A handle belongs to one network key.** Putting it on another takes it off the first.
- **`POST /me/push/test`** goes to the device whose network key asks, at once rather than behind the answer, and says what the relay said: `result` is `sent` (the relay passed it to Apple), `gone` (the relay or Apple no longer knows the device, so the network forgot it), or `failed`. `reason` is the relay's (`failed` in its answer, such as `BadDeviceToken` or `hourly-limit`), or `relay-<status>` and `relay-unreachable`; a relay that gives none leaves it out, or says `unknown-handle` for a gone handle. 20 a day per member, and the per-minute limit posting has.
- **A device stops hearing when its network key goes:** it leaves or is removed, it's signed out everywhere, it sends `DELETE /session`, its key is dropped as one of the account's keys past 10 (ended ones go first, then ones nobody is signed in with, then the oldest), or the FID gets a new owner. A handle the relay says is gone goes too.

### Sending

- **After the change is written,** behind the answer, the network sends `POST <relay>/send` with `{ "notes": [{ "handle", "sealed", "collapse" }] }`, at most 40 to a call. Only new posts and summaries have `collapse`.
- **Summaries go from the hourly job,** ahead of its other work, at most 8 relay calls a run, so 320 devices an hour. A device past that waits for the next run.
- **The relay answers `{ "gone": [handle] }`,** the handles Apple no longer knows, and the network forgets them.
- **Nothing is tried again.** A lost note is a missed notification, never a lost post.
- **A new post costs what it writes:** it counts a database row for each device it reaches against its author's 5,000 a day.

### The note

```json
{ "v": 1, "kind": "post", "fid": 3, "username": "mika", "text": "Hike at 9? @sana", "pictures": 1,
  "post": "0x…", "thread": "0x…", "count": 1, "usernames": ["mika"],
  "face": "/media/ab12…/thumb?e=…&s=…", "picture": "/media/cd34…/display?e=…&s=…" }
```

| Field | Value |
| --- | --- |
| `v` | `1` |
| `kind` | `post`, `reply`, `mention`, `approved`, `request`, `joined`, `report`, or `test` |
| `fid`, `username` | Who posted, replied, mentioned, asked, joined, or reported. For `approved`, the person let in, and for `test`, the person who asked |
| `text` | The post's text with mentions as `@username`, a report's note, or empty. Up to 280 characters, and cut shorter, ending in `…`, only if the note would pass 2,048 bytes |
| `pictures` | How many pictures the post has |
| `post` | The new post or reply, or the reported post. `null` for `approved`, `request`, `joined`, and `test` |
| `thread` | The top-level post: the post itself, or the one a reply answers. `null` for `approved`, `request`, `joined`, and `test` |
| `count` | `post` only. How many new posts this device has heard of this hour (UTC), this one included. In a summary, how many it hasn't read, up to 999 |
| `usernames` | `post` only. Up to three of their authors, most recent first, each once |
| `face` | Optional. The picture of who the note is about: this network's own signed image link at `thumb`, without the origin. Left out when they have no picture here, as someone still waiting hasn't, and when the note counts several posts |
| `picture` | Optional. The post's first picture, the same way at `display`. Left out without one, and when the note counts several posts |
| `story` | Optional, `true`, on a `reply` to one of your [stories](#stories) rather than to a post. Older apps read a reply |

In a summary, `post`, `thread`, `fid`, and `username` are the newest unread post's, and `text`, `pictures`, `face`, and `picture` are only filled when `count` is 1.

The app writes the words from these, with the network's name as the phone saved it at join, never a name from the note:

- **One person's note** (a reply, a mention, one new post, a request, a join, a report) has their username on top, the network under it, then what they did: "mika", "37 Club", "Replied with a picture". iOS shows their face where the app's icon would be, with the icon small on its corner, and the picture beside the words.
- **Any other** (several posts, "You're in.", a test) has the network on top and the app's icon: "37 Club", "3 new posts from mika, sana, and dave".

`face` and `picture` are paths, not links, so a note can't name a server: the phone asks the network it saved, over HTTPS, for JPEG, PNG, or GIF, with no cookies, and follows no redirect. A path that isn't `/media/`, an image's ID, the size, `e`, and `s` is dropped. Their links last a week, since Apple keeps a note for a phone that's off. A face that's missing or doesn't load shows as the person's [generated picture](#pictures), and a picture that doesn't load leaves the words alone.

### Sealing

- **AES-256-GCM** under the device's key, over the note's UTF-8 JSON, with a random 12-byte nonce and no associated data.
- **`sealed`** is base64url, without padding, of the nonce, the ciphertext, and the 16-byte tag. A note is at most 2,048 bytes, so `sealed` stays under 3 KB, inside Apple's 4 KB.
- **Test vectors** (key, nonce, plaintext, sealed) are in [network/test/push-vectors.json](../network/test/push-vectors.json).

### Twice a day

A device set to `digest` hears, at 9 a.m. and 9 p.m. on its own clock (`tz`), how many posts its member hasn't read:

- **Unread** is a post, not a reply, newer than both the member's seen and when the device first gave the network its push, not deleted, not the member's own, and not from someone they muted. Counted as the summary goes, so a post deleted since doesn't count.
- **Only when something's new** since the device's last summary. Nothing new, nothing sent, even with posts still unread.
- **One a slot.** A run of the hourly job that's late or missed catches up on the next, with one summary, not one per slot missed.
- **Each replaces the last** still showing, through `collapse` (below).
- **Two a day, and the server holds itself to it.** Where notes leave, each note about new posts to a `digest` device counts against that device's day on its own clock. A third in a day is dropped and logged, not sent late, whatever asked for it. The same check sends a note about new posts to no device set to `replies` or `off`, and doesn't count `all`. Replies, mentions, "You're in.", the admin's requests and reports, and a test are never counted.

### Grouping new posts

New posts within a clock hour (UTC) show as one notification per network that updates in place. Each new-post note carries `collapse`, which the relay passes to Apple as `apns-collapse-id`, so the next note with the same value replaces the last. It's base64url of the SHA-256 of these UTF-8 bytes, 43 characters:

```
fatline collapse
<handle>
<the hour: Unix seconds divided by 3,600, rounded down>
```

A summary's `collapse` is the same with `digest` in place of the hour, so each summary replaces the device's last.

It's per handle, which is per device and network, so neither the relay nor Apple can tell from it which network a note came from, or which devices share one.

### What each side sees

| Who | Sees | Never sees |
| --- | --- | --- |
| The network | What it already sees, each device's relay, handle, key, and time zone, the newest post each member has seen, and when a phone loads a note's face or picture, which is about when the note arrived | The device token |
| The relay | The handle, the device token, the sending domain, the time, the note's size, `collapse` | Names, words, which post, the key |
| Apple | The device token, the handle, the time, the note's size, `collapse` | Names, words, which network |

## What the admin can and can't do

The server sees everything posted on it. Nothing is encrypted between members.

**The iPhone app checks signatures; the Mac app doesn't yet.** The server checks every message it receives, and the iPhone app checks the server: signatures stop the server, or anyone with its database, from inventing a post or changing one.

- **For each post,** each time it arrives, the app checks the hash and the signature, and that what the answer shows is what was signed: the author, time, text, mentions, the post it answers, and each attachment. The server may leave an attachment out, such as a picture it no longer has, but can't add one. Quoted posts are checked the same way. Since quoted posts carry pictures and post links carry their posts (November 25, 2026), an app should check a quoted post's pictures against its message too, and that the post a post link carries has the hash the link names.
- **For each network key,** once, with the answer kept, it checks the key's approval by the device key for this network (`GET /keys/{key}`). That's where the check ends: a post checks back to a device the network let in, and to nothing outside it, since the network takes every device key itself. Until December 2026 apps also checked a Farcaster member's device key against its custody address on Optimism, on a network that hadn't [left Farcaster](#leaving-farcaster).
- **A post that doesn't check out is hidden,** shown as "Post hidden" in its place, and so is one signed by a key the server says it doesn't know. A key the app can't check yet, because the server didn't answer, has its posts shown and is checked on the next read.

With Feedback on, the admin keeps a copy of each post that says `@feedback` after it's deleted, with the posts above it and the ones it quotes until those are deleted ([Feedback](#feedback)).

**The server can make up posts as `feedback`, never as a member.** Since November 27, 2026, the admin's [replies to feedback](#feedback) are posts from FID 0 that nobody signed, and apps that show them take them on the server's word. So the server can write anything as `feedback`. It still can't write as a member: every member's post is signed, and apps skip the checks for FID 0 alone, which no member has. An app that doesn't send `Fatline-Features: feedback-replies` never gets such a post. The admin also sees the errors members' apps show, with the request and build ([Errors from the apps](#errors-from-the-apps)).

Signatures don't stop the server from hiding or deleting posts, and they don't cover what isn't signed: link previews, pictures' bytes behind their signed addresses, counts, likes, usernames, a reply's `root`, the text of notifications, and replies from `feedback`. Until the Mac app checks too, the server can forge posts that the Mac shows. And since a post checks back only to a device the network let in, a network can let a device in as any member and make up posts as them: it vouches for every key. Apps told members when a network they're in left Farcaster, since from then that was true of its members who came with Farcaster too.
