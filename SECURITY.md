# Security

Fatline holds the keys that sign your posts on private networks, so security reports are very welcome.

## Report a problem

Please [report it privately](https://github.com/danromero/fatline-monorepo/security/advisories/new) instead of opening a public issue. Say whether it's the iPhone app, the web app or the network server, which version, and how to reproduce the problem.

Only the latest version of the iPhone app and of the network server gets fixes.

## What counts

- Anything that exposes a device key, a network key, or a session.
- Anything that lets someone post, delete, or act as you, without the network's server itself doing it.
- Anything that lets someone read a private network they aren't in, or post, delete, or act as its admin without being one.
- Anything that lets someone sign in with a passkey or a welcome-back link that isn't theirs.
- Anything that runs code on your device through a post, an image, a link preview, or a server's answer.
- Anything that gets the iPhone app to show a post whose signature doesn't check out, or that a key the network let in didn't sign.
- Anything that lets what one network says change how the app checks another network's posts.

A network's server can make up posts as its members: the app checks a post back to a device the network let in, not to anything outside it. That's the trust a network asks for, not a bug. Before Fatline left Farcaster, the app checked Farcaster members' keys against Farcaster's ID registry; it no longer does, for any network. [docs/NETWORK.md](docs/NETWORK.md#what-the-admin-can-and-cant-do) says what signatures cover.

The README's [What a network can do](README.md#what-a-network-can-do) section lists what a server and the sites links point to can already do. Those limits are known, but a way to go further than it describes is a real report.
