/**
 * Puts this folder on the Cloudflare account Wrangler is signed in to as a Fatline network, checks it,
 * and prints a code that makes whoever scans it first the admin. `./deploy.sh` runs it (SETUP.md).
 * Running it again with the same --name updates that network and keeps its settings.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { randomBytes } from "node:crypto";
import qrcode from "qrcode-generator";

const HELP = `Usage: ./deploy.sh [options]

Deploys a Fatline network to your Cloudflare account, checks it, and prints a code that makes you
its admin. Run it again with the same --name to update the network; its settings carry over.

  --name NAME         Worker, database and bucket name. Default fatline-network
  --domain HOST       A host on a domain in this Cloudflare account, such as social.example.com.
                      Default: the free workers.dev address. Settle it before anyone joins
  --title TEXT        The network's name in the apps. Default: its address
  --keep DAYS         forever, 30 or 14: how long posts are kept. Default forever
  --var KEY=VALUE     Any other setting from SETUP.md, such as WEB=on. Can be given more than once
  --account ID        The Cloudflare account, by ID or name, when you have more than one
  --no-pictures       Deploy without an R2 bucket even when the account has R2
  --reuse             Use a Worker, database or bucket of this name that's already on the account
  --dry-run           Write the config and run Wrangler's dry run. Changes nothing on the account
  --help              This text`;

const root = fileURLToPath(new URL("..", import.meta.url));
const wranglerPath = join(root, "node_modules/.bin/wrangler");
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,55}[a-z0-9])?$/;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const KEEP: Record<string, string> = { forever: "forever", "30": "30 days", "30d": "30 days", "30 days": "30 days", "14": "14 days", "14d": "14 days", "14 days": "14 days" };

type Config = Record<string, any>;
type Result = { ok: boolean; out: string };

function fail(message: string): never {
  console.error(`\n${message}`);
  process.exit(1);
}

const say = (message: string) => console.log(message);

/** Wrangler with no terminal, so it never stops to ask. */
function wrangler(args: string[], env: Record<string, string> = {}): Result {
  const result = spawnSync(wranglerPath, args, {
    cwd: root, encoding: "utf8", input: "", maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", ...env },
  });
  return { ok: result.status === 0, out: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

/** Wrangler in this terminal, for what the person may need to answer: signing in, a first workers.dev subdomain. */
function wranglerHere(args: string[], env: Record<string, string> = {}): boolean {
  const result = spawnSync(wranglerPath, args, { cwd: root, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false", ...env } });
  return result.status === 0;
}

function json<T>(text: string): T | null {
  const start = text.search(/[[{]/);
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start)) as T;
  } catch {
    return null;
  }
}

/** wrangler.jsonc without its whole-line comments, which is all it has. */
function readConfig(path: string): Config {
  return JSON.parse(readFileSync(path, "utf8").replace(/^\s*\/\/.*$/gm, ""));
}

const sqlText = (value: string) => `'${value.replaceAll("'", "''")}'`;

function qr(text: string): string {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  const margin = 2;
  const dark = (row: number, column: number) => row >= 0 && column >= 0 && row < size && column < size && code.isDark(row, column);
  const lines: string[] = [];
  // Two rows a line, drawn dark on light whatever the terminal's colors, so a camera reads it.
  for (let row = -margin; row < size + margin; row += 2) {
    let line = "";
    for (let column = -margin; column < size + margin; column++) {
      line += `\x1b[38;5;${dark(row, column) ? 16 : 231}m\x1b[48;5;${dark(row + 1, column) ? 16 : 231}m▀`;
    }
    lines.push(`${line}\x1b[0m`);
  }
  return lines.join("\n");
}

async function chooseAccount(accounts: { id: string; name: string }[], wanted: string | undefined): Promise<string> {
  if (process.env.CLOUDFLARE_ACCOUNT_ID) return process.env.CLOUDFLARE_ACCOUNT_ID;
  if (wanted) {
    const found = accounts.find((account) => account.id === wanted || account.name.toLowerCase() === wanted.toLowerCase());
    return found?.id ?? fail(`No account called ${wanted}. Yours: ${accounts.map((account) => account.name).join(", ")}.`);
  }
  if (accounts.length === 1) return accounts[0]!.id;
  if (accounts.length === 0) fail("This Cloudflare sign-in has no accounts.");
  if (!process.stdin.isTTY) fail("You have more than one Cloudflare account. Pick one with --account.");
  accounts.forEach((account, index) => say(`  ${index + 1}. ${account.name}`));
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = Number(await prompt.question("Which account? "));
  prompt.close();
  return accounts[answer - 1]?.id ?? fail("That isn't one of the numbers.");
}

async function main() {
  const { values: options } = parseArgs({
    options: {
      name: { type: "string", default: "fatline-network" },
      domain: { type: "string" },
      title: { type: "string" },
      keep: { type: "string" },
      var: { type: "string", multiple: true, default: [] },
      account: { type: "string" },
      "no-pictures": { type: "boolean", default: false },
      reuse: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (options.help) return say(HELP);

  const name = options.name!.toLowerCase();
  if (!NAME.test(name)) fail("--name takes lowercase letters, numbers and dashes, up to 57.");
  const bucketName = `${name}-media`;
  const domain = options.domain?.toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (domain !== undefined && !HOST.test(domain)) fail(`${options.domain} isn't a host, such as social.example.com.`);
  const keep = options.keep === undefined ? undefined : (KEEP[options.keep.toLowerCase()] ?? fail("--keep takes forever, 30 or 14."));
  const extra: Record<string, string> = {};
  for (const pair of options.var!) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/s.exec(pair);
    if (!match) fail(`--var takes KEY=VALUE, not ${pair}.`);
    if (["ADMIN_CODE", "MEDIA_SECRET"].includes(match[1]!)) fail(`${match[1]} is a secret: npx wrangler secret put ${match[1]} -c networks/${name}.jsonc`);
    extra[match[1]!] = match[2]!;
  }
  const dryRun = options["dry-run"]!;

  // 1. Signed in, to one account.
  type Who = { loggedIn?: boolean; accounts?: { id: string; name: string }[] };
  let who = json<Who>(wrangler(["whoami", "--json"]).out);
  if (!who?.loggedIn) {
    if (process.env.CLOUDFLARE_API_TOKEN) fail("CLOUDFLARE_API_TOKEN didn't sign in. Check the token, or unset it to sign in with a browser.");
    say("Signing in to Cloudflare in your browser.");
    if (!wranglerHere(["login"])) fail("Couldn't sign in to Cloudflare.");
    who = json<Who>(wrangler(["whoami", "--json"]).out);
    if (!who?.loggedIn) fail("Couldn't sign in to Cloudflare.");
  }
  process.env.CLOUDFLARE_ACCOUNT_ID = await chooseAccount(who.accounts ?? [], options.account);

  // 2. Pictures need R2, which an account adds through a checkout in the dashboard. Without it, the
  // network starts without pictures, and running this again once R2 is on adds them.
  let pictures = false;
  if (!options["no-pictures"]) {
    const r2 = wrangler(["r2", "bucket", "list"]);
    if (r2.ok) pictures = true;
    else if (!/10042|enable R2/i.test(r2.out)) fail(`Couldn't list R2 buckets:\n${r2.out}`);
  }

  // 3. What this name already has on the account.
  const configPath = join(root, "networks", `${name}.jsonc`);
  const previous = existsSync(configPath) ? readConfig(configPath) : null;
  const workerExists = wrangler(["deployments", "list", "--name", name, "--json"]).ok;
  const database = json<{ uuid?: string }>(wrangler(["d1", "info", name, "--json"]).out);
  const bucketExists = pictures && wrangler(["r2", "bucket", "info", bucketName]).ok;
  if (!previous && !options.reuse) {
    const taken = [workerExists && `a Worker called ${name}`, database?.uuid && `a database called ${name}`, bucketExists && `a bucket called ${bucketName}`].filter(Boolean);
    if (taken.length) fail(`This account already has ${taken.join(", ")}. Pick another --name, or run again with --reuse to use them.`);
  }

  // 4. The config: wrangler.jsonc's bindings and limits, with this network's names, and the settings
  // the last run wrote, which carry over unless a flag changes them.
  const template = readConfig(join(root, "wrangler.jsonc"));
  const previousHost: string | undefined = previous?.vars?.NETWORK_HOST;
  if (previousHost && domain && domain !== previousHost) {
    fail(`${name} is at ${previousHost}. A new address means every member adds the network again; to do that anyway, edit networks/${name}.jsonc.`);
  }
  const host = domain ?? previousHost;
  const vars: Record<string, string> = { ...template.vars, ...previous?.vars, ...extra };
  // Settings an older run may have written, which nothing reads now that Farcaster is out: the network
  // keeps its admin itself (`settings.admin_fid`, migration 43).
  for (const gone of ["ADMIN_FID", "HUB_URL", "OPTIMISM_RPC_URL", "FNAME_URL", "ACCOUNTS", "PASSKEYS", "INVITE_PATH"]) delete vars[gone];
  if (host) vars.NETWORK_HOST = host;
  const config: Config = {
    ...template,
    $schema: "../node_modules/wrangler/config-schema.json",
    name,
    main: "../src/server/index.ts",
    assets: { ...template.assets, directory: "../web/dist" },
    d1_databases: [{ binding: "DB", database_name: name, ...(database?.uuid ? { database_id: database.uuid } : {}) }],
    r2_buckets: [{ binding: "MEDIA", bucket_name: bucketName }],
    vars,
  };
  // This script builds the web app itself, from this folder.
  delete config.build;
  if (!pictures) delete config.r2_buckets;
  for (const key of ["observability", "routes", "workers_dev", "preview_urls"]) if (previous && key in previous) config[key] = previous[key];
  if (host) Object.assign(config, { workers_dev: false, preview_urls: false, routes: [{ pattern: host, custom_domain: true }] });

  mkdirSync(join(root, "networks"), { recursive: true });
  const written = dryRun ? join(root, "networks", `${name}.dry-run.jsonc`) : configPath;
  writeFileSync(written, `// ${name}, as ./deploy.sh last deployed it. Its settings carry over when deploy.sh runs again.\n${JSON.stringify(config, null, 2)}\n`);

  const built = spawnSync("npm", ["run", "--silent", "build:web"], { cwd: root, encoding: "utf8" });
  if (built.status !== 0) fail(`Couldn't build the web app:\n${built.stdout}${built.stderr}`);

  if (dryRun) {
    const check = wranglerHere(["deploy", "--dry-run", "-c", written]);
    rmSync(written);
    say(check ? `\nDry run done. Nothing changed on the account${pictures ? "" : "; the network would have no pictures, since the account has no R2"}.` : "");
    return;
  }

  // 5. The database and bucket, by name, so the deploy asks nothing.
  if (!database?.uuid) {
    const made = wrangler(["d1", "create", name]);
    const id = json<{ uuid?: string }>(wrangler(["d1", "info", name, "--json"]).out)?.uuid;
    if (!id) fail(`Couldn't make the database:\n${made.out}`);
    config.d1_databases[0].database_id = id;
    writeFileSync(configPath, `// ${name}, as ./deploy.sh last deployed it. Its settings carry over when deploy.sh runs again.\n${JSON.stringify(config, null, 2)}\n`);
  }
  if (pictures && !bucketExists) {
    const made = wrangler(["r2", "bucket", "create", bucketName]);
    if (!made.ok) fail(`Couldn't make the bucket:\n${made.out}`);
  }

  // 6. Secrets the network doesn't have yet, uploaded with the version: one to sign image links, and
  // the admin code, which lets nobody in once someone has used it.
  type Deployment = { created_on?: string; versions?: { version_id: string }[] };
  const deployments = workerExists ? (json<Deployment[]>(wrangler(["deployments", "list", "--name", name, "--json"]).out) ?? []) : [];
  const live = deployments.toSorted((a, b) => (b.created_on ?? "").localeCompare(a.created_on ?? ""))[0]?.versions?.[0]?.version_id;
  const secrets = workerExists ? (json<{ name: string }[]>(wrangler(["secret", "list", "-c", configPath]).out) ?? []).map((secret) => secret.name) : [];
  const claimedBy = () => {
    const rows = json<{ results?: { value: string }[] }[]>(wrangler(["d1", "execute", name, "--remote", "-c", configPath, "--json", "--command", "SELECT value FROM settings WHERE key = 'admin_fid'"]).out);
    return rows?.[0]?.results?.[0]?.value ?? null;
  };
  const codePath = join(root, "networks", `${name}.code`);
  const upload: Record<string, string> = {};
  if (!secrets.includes("MEDIA_SECRET")) upload.MEDIA_SECRET = randomBytes(32).toString("hex");
  if (!secrets.includes("ADMIN_CODE")) {
    upload.ADMIN_CODE = randomBytes(12).toString("base64url");
    writeFileSync(codePath, `${upload.ADMIN_CODE}\n`, { mode: 0o600 });
  }
  const scratch = mkdtempSync(join(tmpdir(), "fatline-deploy-"));
  const secretsFile = join(scratch, "secrets.json");
  const outputFile = join(scratch, "output.ndjson");
  writeFileSync(secretsFile, JSON.stringify(upload), { mode: 0o600 });

  // 7. Deploy. In this terminal, since a brand-new account is asked to pick its workers.dev subdomain.
  say(`\nDeploying ${name}${pictures ? "" : ", without pictures"}.`);
  const deployed = wranglerHere(["deploy", "-c", configPath, ...(Object.keys(upload).length ? ["--secrets-file", secretsFile] : [])], { WRANGLER_OUTPUT_FILE_PATH: outputFile });
  const output = existsSync(outputFile) ? readFileSync(outputFile, "utf8") : "";
  rmSync(scratch, { recursive: true, force: true });
  if (!deployed) fail("The deploy failed. Nothing above changed the network if it was already running.");
  const result = output.split("\n").map((line) => json<{ type?: string; targets?: string[]; version_id?: string }>(line)).find((entry) => entry?.type === "deploy");
  const base = host ? `https://${host}` : result?.targets?.find((target) => /^https:\/\/[^/]+\.workers\.dev$/.test(target));
  if (!base) fail("Deployed, but Wrangler didn't say the address. `npx wrangler deployments list` shows it.");
  const address = new URL(base).host;

  // 8. Wait for the address, through Cloudflare's DNS over HTTPS: a resolver keeps an early "no such
  // host" for a while. Its first request also makes the tables.
  process.stdout.write(`Waiting for ${address}`);
  let up = false;
  for (let attempt = 0; attempt < 60 && !up; attempt++) {
    const asked = spawnSync("curl", ["-sf", "-m", "10", "--doh-url", "https://cloudflare-dns.com/dns-query", "-o", "/dev/null", `${base}/api/v1/`]);
    up = asked.status === 0;
    if (!up) {
      process.stdout.write(".");
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
  say(up ? " up." : "");
  if (!up) fail(`${base} isn't answering yet. A new address can take a few minutes; run ./deploy.sh --name ${name} again to finish.`);

  // 9. Name and retention, when asked for. The admin can change both later.
  const set: string[] = [];
  if (options.title !== undefined) set.push(`('name', ${sqlText(options.title.trim())})`);
  if (keep) set.push(`('retention', ${sqlText(keep)})`);
  if (set.length) {
    const saved = wrangler(["d1", "execute", name, "--remote", "-c", configPath, "--command", `INSERT INTO settings (key, value) VALUES ${set.join(", ")} ON CONFLICT (key) DO UPDATE SET value = excluded.value`]);
    if (!saved.ok) say(`Couldn't save the name or retention. Set them on the admin pages.\n${saved.out}`);
  }

  // 10. From outside, as docs/NETWORK.md says it answers. It writes nothing.
  const problems: string[] = [];
  if (spawnSync("sh", ["-c", "command -v jq"]).status === 0) {
    const checked = spawnSync(join(root, "check.sh"), [base], { cwd: root, encoding: "utf8" });
    if (checked.status !== 0) problems.push(...checked.stdout.split("\n").filter((line) => line.startsWith("FAIL")));
  } else {
    problems.push("check.sh skipped: it needs jq");
  }

  // 11. How to join it as the admin.
  const claimed = claimedBy();
  const code = existsSync(codePath) ? readFileSync(codePath, "utf8").trim() : null;
  // Once used, the code lets nobody in, so there's no need to keep it.
  if (claimed && code) rmSync(codePath);
  say(problems.length ? `\nChecks:\n${problems.join("\n")}` : "Checks passed.");
  say(`\n${name} is live at ${address}`);
  if (claimed) {
    say(`Its admin is member ${claimed}, who signs in on a new device with their passkey.`);
  } else if (code) {
    say("\nScan this with your iPhone's camera to join as its admin, or enter the code below in Fatline's Add Network.");
    say("Whoever uses it first is the admin, so keep it to yourself.\n");
    say(qr(`fatline://join?network=${encodeURIComponent(address)}&invite=${encodeURIComponent(code)}`));
    say(`\n${code}@${address}`);
  } else {
    say(`It has an admin code from an earlier run that isn't in networks/${name}.code. Set a new one: npx wrangler secret put ADMIN_CODE -c networks/${name}.jsonc`);
  }
  if (!pictures) {
    say(options["no-pictures"]
      ? `\nPictures are off (--no-pictures). Run ./deploy.sh --name ${name} without it to turn them on.`
      : `\nPictures are off: this account has no R2. Add R2 in the Cloudflare dashboard (R2, then the checkout), then run ./deploy.sh --name ${name} again.`);
  }
  say(`\nUpdate later: git pull && npm ci && ./deploy.sh --name ${name}`);
  if (live) say(`Undo this deploy: npx wrangler rollback ${live} -c networks/${name}.jsonc`);
  say("Whoever can open this Cloudflare account can read everything posted on the network.");
  if (problems.length) process.exitCode = 1;
}

await main();
