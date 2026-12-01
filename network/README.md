# Fatline network

A small private social network on your own server, for people you invite. [docs/NETWORK.md](../docs/NETWORK.md) describes what a network server answers and how the apps sign what they send.

This folder has:

- `src/server`: the server, a Cloudflare Worker on D1, with images in R2 and their smaller sizes from Cloudflare's Images binding. It creates its own tables on its first request.
- `src/protocol`: the signed messages, approvals, and limits from the spec, which the server and clients share.
- `client`: a scripted client that joins a network and posts the way the apps will.
- `web`: the web app, for computers, which a network with `WEB=on` serves at its own address ([Browsers](../docs/NETWORK.md#browsers)). Experimental. `npm run demo:web` runs it locally with made-up people, and `npm run size` holds its first view to 40 kB of script and 10 kB of styles.

The admin pages are at `/admin`, reached through a one-time link the app or `npm run client -- admin-link` asks for.

## Try it

```bash
npm ci
npm run demo
```

This starts a local network with made-up accounts and walks through everything it does: opening accounts with an invite, posting, replying, quoting, liking, what the server refuses, deleting, muting, reporting, removing someone, leaving, and deleting after 30 days. Each step is checked, and the walkthrough stops at the first one that fails. Nothing leaves your computer.

Afterward the network keeps running, with a key file for each account in `.demo`, so you can carry on as any of them with the scripted client. It prints a few commands to try. Ctrl-C stops it and deletes the key files. `npm run demo -- --exit` stops at the end of the walkthrough instead.

## Deploy it

`./deploy.sh` puts a network on your own Cloudflare account in under a minute, checks it, and prints a QR code that makes you its admin. [SETUP.md](SETUP.md) has the details and options. It's written for a coding agent: give yours the link, or follow it yourself.

## Run it locally

```bash
npm ci
npx wrangler dev --var ADMIN_CODE:<a code of 8 or more letters and digits>
```

It listens on `http://localhost:8787` with a local database. To reach it from a phone, put it behind a tunnel with an HTTPS address and set `NETWORK_HOST` to that address's host.

Whoever opens the first account with `ADMIN_CODE` as their invite runs the network: `npm run client -- open CODE@localhost:8787 yourname --keys me.json`. The other settings are in [SETUP.md](SETUP.md#options): your own domain, stories, the web app, and the rest.

## Run the tests

Use Node 22.18 or later.

```bash
npm ci
npm run typecheck
npm test
```

The server tests run the Worker under `wrangler dev` with an in-memory database, with members who open their accounts with invites, so they need nothing outside your computer. A few lay down a database as a deploy from before December 2026 left it (`test/seeded.ts`), with members who came with Farcaster, to check the server leaves Farcaster and keeps their devices.

## The scripted client

```bash
npm run client -- help
```

`sample` prints an account request, a join, and one signed message of each type without sending anything. `open CODE@host USERNAME` opens an account with an invite. The other commands talk to a server.

The client keeps its keys in a plain file, one account on one network, so use it only for testing.
