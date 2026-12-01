// One local network for trying the web app in a browser. `npm run demo:web` builds the app, starts
// Pine Street with WEB=on at http://localhost:8800 (PORT changes it), fills it with posts, replies,
// likes, pictures, and activity for june, among it a reply from feedback to june's @feedback, and keeps
// running until Ctrl-C. Every account is one the network keeps, opened with an invite. Nothing leaves this
// computer. Its own port, so it runs beside `npm run demo:phone`.
//
// A browser signs in with a passkey, or by an iPhone scanning its code, so this stands in for the
// iPhone: the sign-in page's code holds a link, `http://localhost:8800/w/0x…`, also on the code as its
// `data-link`. Then
//   curl "http://127.0.0.1:8801/approve?key=0x…"            june's device approves that browser's key
//   curl "http://127.0.0.1:8801/approve?key=0x…&as=helen"   helen's does, the admin, whose Settings has Manage Network
//   curl "http://127.0.0.1:8801/update"                      fatline.tech posts an update, New in Activity within about a minute
//
// The invite's link joins with a username and a passkey, and the sign-in screen offers Use Your Passkey. Then
//   curl "http://127.0.0.1:8801/welcome-back"                helen's welcome-back link for nell, one of the network's own accounts
//   curl "http://127.0.0.1:8801/welcome-back?signOut=1"      the same, signing nell's devices out first
import { createServer } from "node:http";
import { fromHex } from "../src/protocol/protobuf.ts";
import { NetworkClient } from "./client.ts";
import { newPerson, startNetwork, TEST_PNG } from "./local.ts";
import type { Person } from "./local.ts";

const [helen, ava, jules, june, sam, sana, theo] = ["helen", "ava", "jules", "june", "sam", "sana", "theo"].map((name) => newPerson(name)) as [Person, Person, Person, Person, Person, Person, Person];
/** A made-up console, so helen's Settings on the web has its Manage Network row. Nothing answers there. */
const MANAGE = "https://admin.example/n/pinestreet/admin";
const network = await startNetwork({ port: Number(process.env.PORT) || 8800, vars: { WEB: "on", ADMIN_URL: MANAGE } });

/** Opens `person`'s account with `invite`, or the admin code, which makes helen the admin, and signs in. */
const member = async (person: Person, invite?: string) => {
  const client = await network.open(person, invite);
  await client.signIn();
  return client;
};

const h = await member(helen);
await h.updateSettings({ name: "Pine Street" });
const code = (await h.createInvite({ uses: null })).code;
const [a, j, ju, sn, t] = [await member(ava, code), await member(jules, code), await member(june, code), await member(sana, code), await member(theo, code)];
await h.updateProfile({ displayName: "Helen Okafor", bio: "Number 3. I run this, and the Saturday market." });
await t.updateProfile({ displayName: "Theo Marsh", bio: "Number 14, the blue door. Bikes, bread, and the tool library in the garage." });
await ju.updateProfile({ displayName: "June Park" });

const glove = await ju.post({ text: "Lost: one orange glove near the mailboxes. Left hand." });
for (const liker of [a, sn, t, h, j]) await liker.like({ fid: june.fid, hash: glove });
await h.reply({ fid: june.fid, hash: glove }, { text: "Found it on the fence by number 9. It's on your porch now." });
// Only pictures: a post of june's that's liked, and a reply to her. Activity shows the one at the row's end and the other in full.
const porch = await ju.post({ text: "", embeds: [{ url: (await ju.uploadImage(TEST_PNG, "image/png")).url }] });
for (const liker of [t, a]) await liker.like({ fid: june.fid, hash: porch });
await t.reply({ fid: june.fid, hash: glove }, { text: "", embeds: [{ url: (await t.uploadImage(TEST_PNG, "image/png")).url }] });
// A link with the card ava's iPhone would send for it, so the web leaves the link out of the text.
const closures = "https://example.org/closures";
const closed = await a.post({ text: `Road closures for Sunday's 10K are posted. Alder and Third shut from 7 to 11, so move your car tonight. ${closures}`, embeds: [{ url: closures }] });
await a.sendPreviews(closed, [{ url: closures, title: "Sunday 10K: road closures", description: "Alder and Third are closed from 7 to 11 am. Cars left on the route are towed to the school lot.", image: (await a.uploadImage(TEST_PNG, "image/png")).id }]);
// And a card with no picture, whose words fill it.
const market10k = "https://example.org/10k";
const signup = await t.post({ text: `Still room in the 10K if anyone wants to run it with me. ${market10k}`, embeds: [{ url: market10k }] });
await t.sendPreviews(signup, [{ url: market10k, title: "Pine Street 10K: sign up", description: "Sunday at 8. Entries close Friday at noon." }]);
await member(sam, code);
const cat = await sn.post({ text: "Grey cat with a red collar on Alder. She's on my porch with water. Anyone missing her?", embeds: [{ url: (await sn.uploadImage(TEST_PNG, "image/png")).url }] });
await a.reply({ fid: sana.fid, hash: cat }, { text: "That's Miso, from number 20. I'll text them." });
const market = await h.post({ text: "Farmers market moves to the school lot this Saturday. Same hours, 8 to 1." });
const bread = await sn.reply({ fid: helen.fid, hash: market }, { text: "Is the bread stall coming back? I've missed that sourdough all month." });
await j.reply({ fid: helen.fid, hash: market }, { text: "The school lot has far better parking. Good call." });
const tables = await ju.reply({ fid: helen.fid, hash: market }, { text: "Tables are covered. I have six in the garage." });
await sn.reply({ fid: june.fid, hash: tables }, { text: "Perfect, thank you. Can you drop them at the lot by 7:30?" });
await j.post({ text: "@june could we borrow your ladder on Sunday? Gutters again.", handles: new Map([["june", june.fid]]) });
for (const liker of [t, h]) await liker.like({ fid: june.fid, hash: tables });
await t.reply({ fid: sana.fid, hash: bread }, { text: "The bread stall is back too. He told me himself." });
await ju.like({ fid: theo.fid, hash: (await t.feed()).posts[0]!.hash }).catch(() => {});
// A post that ends with a link to a post here: the web app shows the quote's card and leaves the link out.
const gloveLink = `https://${network.host}/p/${glove}`;
await t.post({ text: `The glove made it home.\n\n${gloveLink}`, embeds: [{ url: gloveLink }] });
// june's feedback, which helen marks fixed and answers once it's out: a reply from feedback in june's
// Activity and under her post (design/feedback-replies-plan.md).
await h.updateSettings({ feedback: true });
const asked = await ju.post({ text: "@feedback Clicking Home while I'm on it should go back to the top." });
const pages = await h.adminPages();
await pages.submit(`/admin/feedback/${asked}/fixed`);
await pages.submit(`/admin/feedback/${asked}/reply`, { reply: "Live now: click Home again to go to the top. Thanks, june!" });

// What's new in the Fatline apps, as fatline.tech/updates.json lists them: builds 34 and 35's notes,
// from two days back, so they're read once a browser signs in. /update posts another, which is New.
const day = 86_400;
const at = Math.floor(Date.now() / 1000);
const updates = [
  { id: 13, platforms: ["iphone"], build: 35, headline: "Back to the top", line: "Tap Home or Activity again to jump up. Thanks, @phil.", posted: at - 2 * day },
  { id: 12, platforms: ["web"], build: null, headline: "Web client now available at https://37.fatline.tech", line: "", posted: at - 3 * day },
];
const toPost = [
  { platforms: ["web"], build: null, headline: "Settings on the web", line: "Edit your profile, or leave, from a computer." },
  { platforms: ["iphone", "web"], build: 36, headline: "Whole pictures", line: "One picture shows uncropped, as on X." },
  { platforms: ["iphone"], build: 36, headline: "Pick your notifications", line: "Twice a day, all posts, or just replies." },
];
network.outside.updates = { updates };

// A stand-in for the iPhone that scans the sign-in code: june's device, or helen's, approves a browser's key.
let nell: NetworkClient | undefined;
const control = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://control");
  try {
    if (url.pathname === "/approve") {
      const key = fromHex(url.searchParams.get("key") ?? "");
      if (key?.length !== 32) throw new Error("key should be the 0x… in the sign-in link");
      const who = url.searchParams.get("as");
      const device = who === "helen" ? h : ju;
      response.end(`${await device.approveBrowser(key, url.searchParams.get("name") ?? "Chrome on Mac")}\n`);
    } else if (url.pathname === "/welcome-back") {
      // nell, one of the network's own accounts, opened the first time and signed in on a phone she then loses.
      nell ??= await NetworkClient.openAccount(network.host, { invite: code, username: "nell" });
      response.end(`${(await h.welcomeBack(nell.fid, { signOut: url.searchParams.has("signOut") })).link}\n`);
    } else if (url.pathname === "/update") {
      // The next of the three, or one of your own: ?headline=…&line=…&where=web|iphone|both
      const headline = url.searchParams.get("headline");
      const where = url.searchParams.get("where") ?? "web";
      const next = headline
        ? { platforms: where === "both" ? ["iphone", "web"] : [where === "iphone" ? "iphone" : "web"], build: where === "web" ? null : 36, headline, line: url.searchParams.get("line") ?? "" }
        : toPost.shift();
      if (!next) throw new Error("that was the last of the three: add ?headline=… for another");
      updates.unshift({ id: 14 + updates.length - 2, ...next, posted: Math.floor(Date.now() / 1000) });
      response.end(`posted: ${next.headline} (the network keeps its copy 30 seconds)\n`);
    } else {
      response.statusCode = 404;
      response.end("approve?key=0x…, or update\n");
    }
  } catch (error) {
    response.statusCode = 500;
    response.end(`${error}\n`);
  }
}).listen((Number(process.env.PORT) || 8800) + 1, "127.0.0.1");

const standIn = `http://127.0.0.1:${(Number(process.env.PORT) || 8800) + 1}`;
console.log(`Pine Street is running with the web app: http://${network.host}

A browser signs in with a passkey, or when an iPhone scans its code. To stand in for the iPhone, copy
the 0x… key from the sign-in page's link (the code's data-link), then:
  curl "${standIn}/approve?key=0x…"            june, a member, approves this browser
  curl "${standIn}/approve?key=0x…&as=helen"   helen does, the admin
  curl "${standIn}/update"                      fatline.tech posts an update (three, then ?headline=…&where=web)

An invite's link, for the "Join Pine Street" screen, which joins with a username and a passkey:
http://${network.host}/i/${code}
  curl "${standIn}/welcome-back"                a welcome-back link for nell, good once (?signOut=1 signs her devices out first)

Ctrl-C stops it.`);

process.once("SIGINT", async () => {
  control.close();
  await network.stop();
  process.exit(0);
});
