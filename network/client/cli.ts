// A scripted client for Fatline networks. Run `npm run client -- help`.
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import { parseArgs } from "node:util";
import { networkHost, parseInvite } from "../src/protocol/approvals.ts";
import { imageURL, makeLike, makePost, makeRemoval, makeUnlike } from "../src/protocol/messages.ts";
import type { Embed, PostRef } from "../src/protocol/messages.ts";
import { toHex } from "../src/protocol/protobuf.ts";
import { NetworkClient } from "./client.ts";
import { clientFrom, identityFrom, keyFileFor, readKeyFile, remember, writeKeyFile } from "./keyfile.ts";
import type { KeyFile } from "./keyfile.ts";
import { accountRequest, approveNetworkKey, Ed25519Key } from "./keys.ts";
import type { Identity } from "./keys.ts";

const HELP = `Usage: npm run client -- <command> [options]

  sample                         Print an account request, a join, and one signed message of each type.
                                 Uses new keys, and sends nothing.
  open CODE@host USERNAME --keys FILE
                                 Open an account with an invite, on a new device key kept in FILE (new
                                 or empty), and join with a network key.
  join HOST --keys FILE          Approve a new network key with the device's key, as after losing one.
  session HOST --keys FILE       Sign in.
  post HOST TEXT --keys FILE     [--image PATH]... [--link URL]... [--quote FID:HASH] [--reply FID:HASH]
  story HOST [TEXT] --keys FILE  [--image PATH]. On a network that takes stories: a line, a picture, or both
  stories HOST --keys FILE       Live stories, by person
  seen HOST HASH --keys FILE     Marks a story watched, for its author's Seen by
  like | unlike HOST FID:HASH --keys FILE
  delete HOST HASH --keys FILE
  network | feed | members | activity | admin-link HOST --keys FILE
  thread HOST HASH --keys FILE

  For the admin:
  invites | blocks | reports | log HOST --keys FILE
  remove | unblock HOST FID --keys FILE
  invite HOST --keys FILE [--code CODE] [--uses N | --uses unlimited]
  settings HOST --keys FILE [--name NAME] [--retention "30 days" | --retention "14 days" | --retention forever]

Keys are kept in FILE in plain text, one account on one network. Use this only for testing.`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    keys: { type: "string" },

    image: { type: "string", multiple: true },
    link: { type: "string", multiple: true },
    quote: { type: "string" },
    reply: { type: "string" },
    code: { type: "string" },
    uses: { type: "string" },
    name: { type: "string" },
    retention: { type: "string" },
  },
});
const [command, ...rest] = positionals;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function loadKeys(): KeyFile {
  if (!values.keys) fail("Needs --keys FILE");
  if (!existsSync(values.keys)) fail(`No key file at ${values.keys}. Run open first.`);
  return readKeyFile(values.keys);
}

function saveKeys(keys: KeyFile) {
  writeKeyFile(values.keys!, keys);
}

function clientFor(keys: KeyFile, host: string): NetworkClient {
  return clientFrom(keys, host) ?? fail(`Not joined to ${host}. Run open first.`);
}

function hostArgument(text: string | undefined): string {
  const host = text ? networkHost(text) : null;
  if (!host) fail(`Not a network address: ${text ?? "(none)"}`);
  return host;
}

function postRef(text: string | undefined): PostRef {
  const match = /^(\d+):(0x[0-9a-fA-F]{40})$/.exec(text ?? "");
  if (!match) fail(`Expected FID:HASH, got ${text ?? "(none)"}`);
  return { fid: Number(match[1]), hash: match[2]!.toLowerCase() };
}

const IMAGE_TYPES = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif" } as const;

const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

async function main() {
  switch (command) {
    case undefined:
    case "help":
      console.log(HELP);
      return;

    case "sample": {
      const host = "friends.example.com";
      const { device, request } = accountRequest(host, "sam", "SAMPLE");
      const identity: Identity = { fid: 1_000_000_000_000, custody: "", device, approval: { issuedAt: 0, signature: "" } };
      const networkKey = Ed25519Key.random();
      const client = new NetworkClient(identity, { host, networkKey, approval: approveNetworkKey(identity, host, networkKey) });
      const target = { fid: 1, hash: "0x" + "ab".repeat(20) };
      const messages = {
        post: await makePost(1, { text: "Dinner at 7? @alice", handles: new Map([["alice", 2]]) }, networkKey),
        postWithEmbeds: await makePost(1, { text: "Menu", embeds: [{ url: imageURL(host, "0123456789abcdef") }, { url: "https://example.com/menu" }] }, networkKey),
        reply: await makePost(1, { text: "In", parent: target }, networkKey),
        quote: await makePost(1, { text: "This one", embeds: [{ post: target }] }, networkKey),
        removal: await makeRemoval(1, target.hash, networkKey),
        like: await makeLike(1, target, networkKey),
        unlike: await makeUnlike(1, target, networkKey),
      };
      print({
        accountRequest: { ...request },
        joinRequest: client.joinRequest(),
        messages: Object.fromEntries(Object.entries(messages).map(([name, message]) => [name, { hash: message.hash, bytes: toHex(message.bytes) }])),
      });
      return;
    }

    case "open": {
      if (!values.keys) fail("Needs --keys FILE");
      // An empty file, as `mktemp` makes, is a new key file. A file with keys in it stays as it is.
      if (existsSync(values.keys) && statSync(values.keys).size > 0) fail(`${values.keys} already holds keys. Use a new file.`);
      const invite = parseInvite(rest[0] ?? "") ?? fail(`Expected CODE@host, got ${rest[0] ?? "(none)"}`);
      const client = await NetworkClient.openAccount(invite.host, { invite: invite.code, username: rest[1] ?? fail("Needs a username") });
      saveKeys(remember(keyFileFor(client.identity), client));
      console.log(`Opened member ${client.fid} on ${invite.host}.`);
      return;
    }

    case "join": {
      const keys = loadKeys();
      const host = hostArgument(rest[0]);
      const client = NetworkClient.forNetwork(identityFrom(keys), host);
      const status = await client.join();
      saveKeys(remember(keys, client));
      console.log(status);
      return;
    }

    case "session": {
      const keys = loadKeys();
      const host = hostArgument(rest[0]);
      const client = clientFor(keys, host);
      const status = await client.signIn();
      saveKeys(remember(keys, client));
      console.log(status);
      return;
    }

    case "post": {
      const client = clientFor(loadKeys(), hostArgument(rest[0]));
      const embeds: Embed[] = [];
      for (const path of values.image ?? []) {
        const type = IMAGE_TYPES[extname(path).toLowerCase() as keyof typeof IMAGE_TYPES];
        if (!type) fail(`Only JPEG, PNG, and GIF: ${path}`);
        const image = await client.uploadImage(readFileSync(path), type);
        embeds.push({ url: image.url });
      }
      for (const url of values.link ?? []) embeds.push({ url });
      if (values.quote) embeds.push({ post: postRef(values.quote) });
      const handles = new Map((await client.members()).map((member) => [member.username.toLowerCase(), member.fid]));
      const draft = { text: rest[1] ?? "", handles, embeds };
      const hash = values.reply ? await client.reply(postRef(values.reply), draft) : await client.post(draft);
      console.log(hash);
      return;
    }

    case "story": {
      const client = clientFor(loadKeys(), hostArgument(rest[0]));
      const [path, extra] = values.image ?? [];
      if (extra) fail("A story has at most one picture.");
      let image: string | undefined;
      if (path) {
        const type = IMAGE_TYPES[extname(path).toLowerCase() as keyof typeof IMAGE_TYPES];
        if (!type) fail(`Only JPEG, PNG, and GIF: ${path}`);
        image = (await client.uploadImage(readFileSync(path), type)).url;
      }
      console.log(await client.story({ text: rest[1], image }));
      return;
    }

    case "stories": {
      const client = clientFor(loadKeys(), hostArgument(rest[0]));
      print(await client.stories());
      return;
    }

    case "seen": {
      const client = clientFor(loadKeys(), hostArgument(rest[0]));
      await client.seen(rest[1] ?? fail("Needs a story's hash"));
      console.log("seen");
      return;
    }

    case "like":
    case "unlike": {
      const client = clientFor(loadKeys(), hostArgument(rest[0]));
      console.log(await (command === "like" ? client.like(postRef(rest[1])) : client.unlike(postRef(rest[1]))));
      return;
    }

    case "delete": {
      const client = clientFor(loadKeys(), hostArgument(rest[0]));
      console.log(await client.remove(rest[1] ?? fail("Needs a hash")));
      return;
    }

    case "network":
    case "feed":
    case "members":
    case "activity":
    case "admin-link": {
      const client = clientFor(loadKeys(), hostArgument(rest[0]));
      const read = { network: () => client.network(), feed: () => client.feed(), members: () => client.members(), activity: () => client.activity(), "admin-link": () => client.adminLink() };
      print(await read[command]());
      return;
    }

    case "thread": {
      const client = clientFor(loadKeys(), hostArgument(rest[0]));
      print(await client.thread(rest[1] ?? fail("Needs a hash")));
      return;
    }

    case "invites":
    case "blocks":
    case "reports":
    case "log": {
      const client = clientFor(loadKeys(), hostArgument(rest[0]));
      const read = { invites: () => client.invites(), blocks: () => client.blocks(), reports: () => client.reports(), log: () => client.log() };
      print(await read[command]());
      return;
    }

    case "remove":
    case "unblock": {
      const client = clientFor(loadKeys(), hostArgument(rest[0]));
      const fid = Number(rest[1]);
      if (!Number.isSafeInteger(fid) || fid < 1) fail("Needs an FID");
      const act = { remove: () => client.removeMember(fid), unblock: () => client.unblock(fid) };
      await act[command]();
      console.log("done");
      return;
    }

    case "invite": {
      const client = clientFor(loadKeys(), hostArgument(rest[0]));
      const uses = values.uses === undefined ? undefined : values.uses === "unlimited" ? null : Number(values.uses);
      const invite = await client.createInvite({ code: values.code, uses });
      console.log(`${invite.code}@${client.host}`);
      return;
    }

    case "settings": {
      const client = clientFor(loadKeys(), hostArgument(rest[0]));
      const retention = values.retention as "14 days" | "30 days" | "forever" | undefined;
      print(values.name !== undefined || retention ? await client.updateSettings({ name: values.name, retention }) : await client.settings());
      return;
    }

    default:
      fail(`Unknown command: ${command}\n\n${HELP}`);
  }
}

await main();
