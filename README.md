# Fatline

A private network in a box: a small social network on a server of your own, for people you know. Everyone in one can read everyone else, and nobody outside can read anything. It's invite only, and each network has its own usernames and sign-ins, so nothing depends on fatline.tech.

There's an iPhone app, and a web app that each network serves itself.

## What's here

| Folder | What it is | Get it |
| --- | --- | --- |
| [`apple`](apple) | The iPhone app | [Join the beta on TestFlight](https://testflight.apple.com/join/SnTSSbrE) |
| [`network`](network) | A network's server, a Cloudflare Worker on D1 and R2, and the web app it serves | [Try it locally](network/README.md#try-it), or [deploy it](network/SETUP.md) |
| [`docs`](docs) | What a network server answers ([NETWORK.md](docs/NETWORK.md)), and how its feed groups replies ([FEED-THREADING.md](docs/FEED-THREADING.md)) | |

## How it works

- **Getting in:** the admin sends an invite link. Open it, pick a username, and save a passkey. That's the whole account: a username, and a key on your device. The network keeps no email, phone number, or password.
- **A new phone or browser:** your passkey lets it in, or a device that's signed in approves it. Lost everything? The admin sends a welcome-back link, good once.
- **Posts** have replies, likes, mentions, quotes, pictures and stories. They stay on the network, and each network says how long it keeps them.
- **Pictures:** upload your own, or keep the one made from your username.
- **Notifications,** on iPhone: new posts, replies, mentions, and for the admin, reports. Each note is sealed for one device with a key that device made, and passes through Fatline's relay at push.fatline.tech, which can't read it; the iPhone writes the words. The [Notifications section](docs/NETWORK.md#notifications) of the spec has the details.

[docs/NETWORK.md](docs/NETWORK.md) is the spec, written so anyone can build a client or a server against it, and [`network`](network) is a server that follows it. To set up your own, give a coding agent [this guide](network/SETUP.md).

## Your keys

Each device makes its own key for each network, and signs every post with it. On iPhone the key stays in that device's Keychain; in a browser, it's a key the page can use but not read, kept in that site's storage. A passkey only lets a new device in; it never signs a post.

## What a network can do

Whoever runs a network's server can read everything posted there, and decides who gets in.

The iPhone app checks every post's signature, and that the key that signed it was approved for that network by a device the network let in. Past that, it takes the network's word: a dishonest server could let in a device under a member's name and post as them, and the app can't tell those posts apart from real ones. Signatures don't cover link previews, the bytes of pictures, counts, likes, or usernames. [What the admin can and can't do](docs/NETWORK.md#what-the-admin-can-and-cant-do) has the details.

The app reads link previews itself, so the network fetches nothing, and the sites a link points to see your IP address.

To report a security problem, see [SECURITY.md](SECURITY.md).

## Farcaster and the Mac

Fatline started as a Farcaster client for Mac, iPhone and Chrome. That client lives on as [Tethys](https://github.com/danromero/tethys), as source code with a guide for building it with an agent. Networks that began with Farcaster accounts [leave Farcaster](docs/NETWORK.md#leaving-farcaster) on December 6, 2026: their members keep their names, pictures and posts. Fatline for Mac has ended; 0.4.1 is its last release, and a network's web app takes its place.

## License

MIT. Inter and BLAKE3 keep their own licenses, which are included next to them.
