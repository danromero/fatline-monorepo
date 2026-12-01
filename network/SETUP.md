# Set up a Fatline network

Instructions for a coding agent, or for anyone at a terminal. Deploy this folder to the user's Cloudflare account as their own private network, check it, and hand them the code that makes them its admin.

A Fatline network is a small private social network on one server. People join with an invite from its admin, pick a username, and sign in on a new device with a passkey; the network keeps every account itself, and nothing posted leaves it. The server is a Cloudflare Worker with a D1 database, and an R2 bucket for pictures when the account has R2. [docs/NETWORK.md](../docs/NETWORK.md) is the full spec, and [README.md](README.md) covers running it locally.

This guide follows `deploy.sh` (which runs `client/deploy.ts`), `wrangler.jsonc`, `src/server/env.ts`, and `check.sh` in this folder. If they disagree with it, they're right.

## Rules

- **Never ask for a recovery phrase or a passkey.** The server needs neither from you. Members sign in from the Fatline app.
- **The admin code is the user's alone.** Whoever uses it first becomes the admin. Show it, or its QR code, to the user only, and never put it in a file, issue, or message.
- **Keep keys out of chat, files, and the repository.** The one optional key here is typed by the user at a hidden prompt.
- **Ask before anything that could cost money:** adding R2 to the account, a paid Workers plan, or a domain.
- **Ask before replacing or deleting anything** already on the account. `deploy.sh` won't take over a Worker, database, or bucket with the same name unless it's given `--reuse`.
- **Tell the user what running it means:** whoever runs the server can read everything posted there. Nothing is encrypted between members.

## Ask the user first

1. **The address.** Either the free `workers.dev` address Cloudflare gives the Worker (the default), or a host on a domain already in their Cloudflare account, such as `social.example.com`. Settle this before anyone joins: the apps know a network by its host, and every signature names it.
2. **Its name and how long posts are kept,** if they know. Both can change later on the admin pages.
3. **Who gets in.** Only people with an invite code from the admin. There's no asking to join.

## What it creates

| On the account | Name | Cost |
| --- | --- | --- |
| Worker | `fatline-network`, or `--name` | The server is written to fit the Workers free plan: 100,000 requests a day |
| D1 database | the same | Free plan: 500 MB per database (5 GB per account), 5 million rows read and 100,000 written a day. Workers Paid ($5 a month): 10 GB per database, and no daily limits |
| R2 bucket | the same, plus `-media` | Only when the account has R2, which it adds through a checkout in the dashboard. Free up to 10 GB a month. Without it, the network has no pictures until R2 is added |
| Images binding | | Makes smaller sizes of each picture. 5,000 new sizes a month are free |
| Six rate limits, one hourly cron | | Free |

Nothing here has a monthly fee. The limits are Cloudflare's as of November 2026, so check its pricing pages before promising the user anything.

## Steps

You need Node.js 22.18 or later, `git`, `curl`, and `jq`.

### 1. Get the code

```bash
git clone --depth 1 https://github.com/danromero/fatline-monorepo.git
cd fatline-monorepo/network
```

Run everything below from this `network` folder, and keep the folder afterward: `networks/<name>.jsonc` in it is the record of the deploy, and updates run from it.

Read `src/server/index.ts` before deploying, so you can tell the user what the server answers. `./deploy.sh --dry-run` shows what would be deployed and changes nothing on the account.

### 2. Deploy

```bash
./deploy.sh
```

With the user's answers:

```bash
./deploy.sh --domain social.example.com --title "Book Club" --keep 30
```

It installs what it needs, then:

1. **Signs in to Cloudflare.** It opens a browser for the user to approve. Where there's no browser, have the user set `CLOUDFLARE_API_TOKEN` themselves, with a token that can edit Workers scripts, D1, and R2, plus Workers routes on the zone for a custom domain. With more than one account, it asks which, or takes `--account`.
2. **Checks for R2.** Without it, the network starts with no pictures, and says so. Adding R2 later and running `./deploy.sh` again turns them on.
3. **Makes the database and bucket,** and refuses if those names are taken.
4. **Builds the web app and deploys.** If the account has never had a Worker, Wrangler asks the user to choose a `workers.dev` subdomain.
5. **Sets two secrets:** one that signs image links, and the admin code.
6. **Waits for the address,** and saves the name and retention if given.
7. **Checks it** with `check.sh`.
8. **Prints the address, a QR code, and the admin code** as `CODE@host`.

It takes under a minute on an account that's signed in. A failed check prints what failed and exits with an error; a new address can take a few minutes, and running it again finishes.

| Flag | What it does |
| --- | --- |
| `--name NAME` | The Worker, database and bucket name. Default `fatline-network` |
| `--domain HOST` | A host on a domain in the account ([Use your own domain](#use-your-own-domain)) |
| `--title TEXT` | The network's name in the apps. Default: its address |
| `--keep DAYS` | `forever`, `30` or `14`. Default `forever` |
| `--var KEY=VALUE` | Any setting under [Other settings](#other-settings) |
| `--no-pictures` | Deploys without a bucket even when the account has R2 |
| `--reuse` | Uses a Worker, database or bucket of that name that's already there |
| `--dry-run` | Writes the config and runs Wrangler's dry run. Changes nothing |

### 3. The user joins as admin

This step is the user's, in Fatline for iPhone.

1. Scan the QR code with the Camera, and open it in Fatline. Or tap the feed's title, then Add Network, and enter `CODE@host`.
2. Pick a username, then save a passkey when the app offers. The passkey is how their next phone or a browser gets in.
3. The app opens the network, with them as its admin. The code then lets nobody else in.

Then confirm it from your side. `members` should be 1:

```bash
npx wrangler d1 execute <name> --remote -c networks/<name>.jsonc --command "SELECT (SELECT value FROM settings WHERE key = 'admin_fid') AS admin, (SELECT COUNT(*) FROM members) AS members"
```

### 4. Make an invite code

Also the user's. In the app, they open Settings, then Manage Network, which signs their browser in to the admin pages at `/admin`.

1. **Settings:** the network's name and how long posts are kept, if they weren't given. A picture is optional.
2. **Invite codes:** choose how many people can use the code and when it expires, then Make a code. It's shown as `CODE@host`.
3. Send that whole string to a friend. They paste it into Add Network.

Each person picks their own username when the code opens their account. Nobody gets in without a code.

### 5. Prove it

Reads can't prove that joining and posting work. Have the user:

1. Post, with a picture if pictures are on.
2. Like it, then delete it.
3. Have one other person join with an invite code and reply to a post.

If all three work, the network is live. Tell the user:

- The address, and that invite codes come from the admin pages.
- Where the `network` folder is, since updates and removal run from it.
- That whoever has their Cloudflare account can read the network's posts.

## Options

Run `./deploy.sh --name <name>` again after each change. Settings carry over from `networks/<name>.jsonc`, so a flag only needs giving once.

### Use your own domain

`--domain social.example.com`. The domain must be an active zone in the same Cloudflare account, and the host must have no DNS record yet.

- It turns off the `workers.dev` address, so the network has one address, and sets `NETWORK_HOST`, the host signatures name. It must be exactly what people type into Add Network.
- Cloudflare makes the DNS record and certificate. A new host can take a few minutes, and a computer that looked it up too early can keep failing for up to half an hour.
- Choose it on the first deploy. Changing the address after people have joined means each of them adds the network again, so `deploy.sh` refuses a different `--domain` later; edit `networks/<name>.jsonc` by hand if that's really wanted.
- **If you do move:** keep the old address on the Worker as a second route, set `NETWORK_HOST` to the new host and `FORMER_HOSTS` to the old one. The old address then sends browsers to the new one, and the app shows the network there as one to remove, so each member adds it again at the new address. Posts stay, but the iPhone app hides the ones from before the move, because every signature names the address ([NETWORK.md](../docs/NETWORK.md#a-network-that-moves)).

### Request logs

The deploy turns Cloudflare's request logs on. They record each request's URL. To turn them off, set `"observability": { "enabled": false }` in `networks/<name>.jsonc` and deploy again. Turn them back on while debugging.

### Other settings

Each is `--var KEY=VALUE`.

| Setting | What it does |
| --- | --- |
| `MINIMUM_MAC_VERSION` | Such as `0.4.0`. Older Mac builds are told to update |
| `PUSH_RELAYS` | The relays the network sends notifications through, separated by commas. Defaults to `https://push.fatline.tech`, which passes sealed notes to Apple and can't read them. A device naming any other relay is refused. `none` turns notifications off |
| `APPLE_APP_ID` | Optional, and only for apps whose Associated Domains name this network's domain. Their App IDs, such as `ABCDE12345.com.example.fatline`, separated by commas. The network then serves Apple's association file, so those apps open post and invite links themselves. Anything not shaped like an App ID is ignored |
| `IPHONE_DOWNLOAD_URL` | Where an invite link's page sends iPhones for the app. Defaults to Fatline's public TestFlight link |
| `FORMER_HOSTS` | Addresses the network had before `NETWORK_HOST`, separated by commas, for a network that moved. Each must still be a route on the Worker ([NETWORK.md](../docs/NETWORK.md#a-network-that-moves)) |
| `STORIES` | Experimental. `on` lets members post stories, a line or a picture that's gone after a day ([NETWORK.md](../docs/NETWORK.md#stories)). Off unless set. Only development builds of the iPhone app show them for now |
| `DAILY_READS` | `off` drops the daily limit on each member's reads, for an account on Cloudflare's Workers Paid plan. Reads are still counted, for the admin's Usage page. Leave it unset on the free plan: there the account's database reads stop for the day once they run out, so one member could stop every network on it ([NETWORK.md](../docs/NETWORK.md#errors)) |
| `WEB` | Experimental. `on` serves the web app at this network's address, for computers: a member signs in with a passkey or by scanning a code with Fatline on their iPhone, and reads and posts there ([NETWORK.md](../docs/NETWORK.md#browsers)). Phones are pointed to the iPhone app. Off unless set. `./check.sh` checks it's being served |
| `ADMIN_URL` | Optional, with `WEB`. An `https` address where you manage this network from a computer, if you've set one up, such as a console in front of the admin pages ([NETWORK.md](../docs/NETWORK.md#console)). Your Settings on the web then has a Manage Network row that opens it. Without it, the admin pages open only from the iPhone app, since a browser's session is never the admin's |
| `UPDATES_URL` | Optional. Where the web app's What's New reads what's new in the Fatline apps (`GET /updates`, [NETWORK.md](../docs/NETWORK.md#members)). Without it, `https://fatline.tech/updates.json`; `off` shows none |

`ADMIN_CODE` and `MEDIA_SECRET` are secrets `deploy.sh` sets. The network then keeps its admin itself, as whoever used the code first. A network deployed before December 2026 with `ADMIN_FID` keeps the admin it named: the server records them on its first run, and reads `ADMIN_FID` no more. `HUB_URL`, `HUB_API_KEY`, `OPTIMISM_RPC_URL`, `FNAME_URL`, `ACCOUNTS`, `PASSKEYS` and `INVITE_PATH` did nothing after that either: `deploy.sh` drops them from `networks/<name>.jsonc`, and the secrets can be deleted with `npx wrangler secret delete`.

## Updating

```bash
git pull
npm ci
./deploy.sh --name <name>
```

- It prints the version it replaced. `npx wrangler rollback <version id> -c networks/<name>.jsonc` goes back to it.
- A rollback changes the code, not the database. New tables and columns stay.

## Backing up

```bash
npx wrangler d1 export <name> --remote --output backup.sql
```

The file holds everything posted, so keep it as private as the network. It doesn't include pictures, which are in the bucket.

## A second network on the same account

`./deploy.sh --name <other name>`. Each network keeps its own rate-limit counts, though every copy of this folder uses the same limit namespaces.

## Removing it

This deletes every post and picture for good. Ask the user first, and offer a backup.

```bash
npx wrangler delete -c networks/<name>.jsonc
npx wrangler d1 delete <name>
npx wrangler r2 bucket delete <name>-media
```

Cloudflare only deletes an empty bucket, so empty it first.

## Troubleshooting

`npx wrangler tail -c networks/<name>.jsonc` shows the Worker's errors as they happen. Its output includes request URLs, so don't share it.

| What happens | Usual cause | Next step |
| --- | --- | --- |
| `deploy.sh` says a name is taken | The account already has a Worker, database or bucket by that name | Pick another `--name`, or `--reuse` once the user agrees |
| It stops at "Waiting for" | A new address isn't answering yet | Run it again in a few minutes |
| Any route answers `500` | A binding is missing | `./deploy.sh --dry-run --name <name>` and compare its list of bindings |
| The app can't add the network | They used Add Network with the address alone, not the admin code | Have them add `CODE@host`, from `networks/<name>.code` or the deploy's output |
| The admin code is refused | Someone already used it | The first `SELECT` in step 3 shows who |
| The real owner's join answers `401` | `NETWORK_HOST` isn't the address they typed, or the device's clock is more than 10 minutes off | Compare the two hosts |
| A join answers `429` | More than 10 joins a minute from one address | Wait a minute |
| No picture button, and uploads answer `503` | The network has no bucket | Add R2 to the account, then run `./deploy.sh` again |
| `/admin` answers `401`, or `302` to `*.cloudflareaccess.com` | The admin pages open only through a one-time link, and behind Cloudflare Access if you put it in front of `/admin` | In the app: Settings, then Manage Network |
