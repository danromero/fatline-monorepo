# Fatline

A private network in a box: a small social network on a server of your own, for people you know. Everyone in one can read everyone else, and nobody outside can read anything. It's invite only, and a network you host keeps its own usernames and sign-ins.

Each network serves its own web app, for computers. There's also an iPhone app, for iOS 27 or later. **The copy of it on TestFlight only opens networks Fatline has approved,** so for a network of your own, use the web app or build your own copy. An experimental [Android client](android/README.md) supports network-local passkeys.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.webp">
  <img src="docs/images/home-light.webp" width="280" alt="Home on iPhone, in a made-up network: stories across the top, a post with a reply, and photos of a dinner">
</picture>

## What's here

| Folder | What it is | Get it |
| --- | --- | --- |
| [`apple`](apple) | The iPhone app | [Build your own copy](apple/README.md) |
| [`network`](network) | A network's server, a Cloudflare Worker on D1 and R2, and the web app it serves | [Try it locally](network/README.md#try-it), or [deploy it](network/SETUP.md) |
| [`account`](account) | The server behind the one Fatline passkey. Fatline runs it, and your own network doesn't need it | |
| [`site`](site) | [fatline.tech](https://fatline.tech). Your own network doesn't need it either | |
| [`docs`](docs) | What a network server answers, how apps sign what they send, and how the feed groups replies ([NETWORK.md](docs/NETWORK.md)) | |

## How it works

- **Getting in:** the admin sends an invite link. Open it, pick a username, and save a passkey. That's the whole account: a username, and a key on your device. The network keeps no email, phone number, or password. Each network has its own usernames and passkeys, so someone in two of them has two. Networks at fatline.tech addresses are moving to one Fatline account with one passkey for all of them; networks hosted anywhere else can't use it yet.
- **A new phone or browser:** your passkey lets it in, or a device that's signed in approves it. Lost everything? The admin sends a welcome-back link, good once.
- **Posts** have replies, likes, mentions, quotes, pictures and stories. They stay on the network, and each network says how long it keeps them.
- **Pictures:** upload your own, or keep the one made from your username.
- **Notifications,** on iPhone: new posts, replies, mentions, and for the admin, reports. Each note is sealed for one device with a key that device made, and passes to Apple through a relay run by whoever built the app, which can't read it; the iPhone writes the words. The [Notifications section](docs/NETWORK.md#notifications) of the spec has the details.

[docs/NETWORK.md](docs/NETWORK.md) is the spec, written so anyone can build a client or a server against it, and [`network`](network) is a server that follows it. To set up your own, give a coding agent [this guide](network/SETUP.md).

## Run your own network

You need:

- A Cloudflare account, with its email address verified. The free plan is enough to start.
- A Mac or Linux computer with Node.js 22.18 or later, `git`, `jq` and `curl`.

Fatline doesn't host networks for other people: yours runs on your own account, and nothing in it goes through Fatline.

```bash
git clone --depth 1 https://github.com/danromero/fatline-monorepo.git
cd fatline-monorepo/network
./deploy.sh                      # or: ./deploy.sh --domain social.example.com --title "Book Club" --keep 30
```

`deploy.sh` signs in to Cloudflare, makes the database and picture bucket, deploys the server and web app, checks them, and prints a link. Open it in your computer's browser to become the network's admin. `npm run admin` then opens the admin pages, where you make invites. Pictures need R2, which Cloudflare adds to an account with a card but doesn't charge for under 10 GB.

**On phones:** Android members can [build the app](android/README.md) and sign in after joining on a computer. For iPhones, build your own copy of the app, which takes a paid Apple Developer account, and your own relay for notifications ([how](network/SETUP.md#on-an-iphone)).

[network/SETUP.md](network/SETUP.md) has every step, option and fix, written so you can hand it to a coding agent.

Stuck? [Open an issue](https://github.com/danromero/fatline-monorepo/issues) with the step and what it printed. Issues are public, so leave out your admin code, invite links and anything from your network.

## Your keys

Each device makes its own key for each network, and signs every post with it. On iPhone the key stays in that device's Keychain; a browser keeps two in that site's storage: one the page can use but not read, and a newer kind the page can read. A passkey only lets a new device in; it never signs a post.

## What a network can do

Whoever runs a network's server can read everything posted there, and decides who gets in.

The iPhone app checks every post's signature, and that the key that signed it was approved for that network by a device the network let in. Past that, it takes the network's word: a dishonest server could let in a device under a member's name and post as them, and the app can't tell those posts apart from real ones. Signatures don't cover link previews, the bytes of pictures, counts, likes, or usernames. [What the admin can and can't do](docs/NETWORK.md#what-the-admin-can-and-cant-do) has the details.

The iPhone app reads link previews itself, so the network fetches nothing for it and the sites a link points to see your IP address. For links posted from the web app, the network's server reads the page's Open Graph tags (except posts on X, which the browser reads from X's oEmbed).

To report a security problem, see [SECURITY.md](SECURITY.md).

## License

MIT. Inter and BLAKE3 keep their own licenses, which are included next to them.
