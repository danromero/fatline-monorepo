// Four local networks for trying the iPhone app in the Simulator, and a control port to change them
// while it's open. `npm run demo:phone` keeps them running until Ctrl-C. Every account is one a network
// keeps, opened with an invite; the app opens frank's at launch with -FatlineJoin.
//
// - Cabin (localhost:8787) and Pine Street (localhost:8788), with posts, replies, and likes, an invite
//   code each for anyone, and one each for frank, whose account the app opens at launch, and for gina.
//   Pine Street takes stories (STORIES=on), with three up; Cabin doesn't.
// - Orchard (localhost:8789), which frank isn't in: its invite, ORCHARD-2026, is for joining from the
//   app's Add Network, with a username.
// - Workshop (localhost:8790), which frank runs, with bob in it, for the admin's errors and feedback in
//   Activity: one of each to start. And frank's own @feedback, already answered: a reply from `feedback`
//   under it, for that reply in his Activity and its thread (design/feedback-replies-plan.md). And a post
//   of frank's that's only a picture, which bob likes, answers with only a picture, and quotes with no
//   words, and bob's mention of frank with two pictures, for Activity's pictures, as `npm run demo:web`
//   seeds june's. This script opens frank's account there with the admin code and seeds it; the phone
//   comes in with a welcome-back link frank makes himself, printed with the launch command.
// - In Cabin, carol's @feedback with alice's reply from `feedback` under it, for one in a feed.
// - gina, a second person, for a second launch with invites of her own.
//
// Control, with curl, while it runs:
//   http://127.0.0.1:8799/post?net=pine&text=Hello   a new post, for the dot on the network not showing
//   http://127.0.0.1:8799/picture?path=/a.jpg&text=Hi a post with that picture, which the network serves as AVIF
//   http://127.0.0.1:8799/reply?text=Hello           a reply under Cabin's dinner post
//   http://127.0.0.1:8799/nest?text=Hello            a reply to carol's reply under it
//   http://127.0.0.1:8799/mention?text=Hello         a post that mentions frank, for Activity; &path=/a.jpg adds a picture,
//                                                    for his notification
//   http://127.0.0.1:8799/answer?text=Hello          a reply to frank's newest post, for Activity; &path=/a.jpg adds a
//                                                    picture, and alone is a reply with only the picture
//   http://127.0.0.1:8799/quote?text=Hello           a post quoting frank's newest post, for Activity
//   Add &who=gina to any of these three for gina, once her launch has joined.
//   http://127.0.0.1:8799/respond?hash=0x…&text=Hi   carol (quinn in Pine Street) answers that post or reply, for
//                                                    a reply to one of frank's replies deep in a conversation
//   http://127.0.0.1:8799/join?net=pine              someone new joins with the invite, for "ivy joined" in the feed
//   http://127.0.0.1:8799/delete                     deletes Cabin's dinner post, for the placeholder
//   http://127.0.0.1:8799/error?text=Hi              bob's app reports an error to Workshop, for frank's Activity
//   http://127.0.0.1:8799/feedback?text=Hi           bob posts "@feedback Hi" in Workshop, for frank's Activity
//   http://127.0.0.1:8799/feedback-reply?hash=0x…&text=Hi  the admin's one reply from feedback under that feedback
//                                                    post, in Workshop (&net=cabin for Cabin), as feedback.ts sends
//                                                    it: for a reply to one frank sends from the app, his push and Activity
//   http://127.0.0.1:8799/screenshots?net=pine&rule=names  what a screenshot shows, as the admin sets it: allowed,
//                                                    names, or posts. The app takes it at its next read of the network.
//                                                    net=workshop sets frank's own, whose screenshots show everything
//   http://127.0.0.1:8799/retention?net=pine&days=14 how long the network keeps posts: 14, 30, or forever without
//                                                    days, for the welcome and the composer's first-post tip
//   http://127.0.0.1:8799/remove                     removes frank from Orchard, once he's in
//   http://127.0.0.1:8799/remove?net=cabin&fid=N     removes someone from Cabin or Pine Street, as its admin
//   http://127.0.0.1:8799/workshop-link              a new welcome-back link for frank in Workshop, if the last one was used
//   http://127.0.0.1:8799/digest                     the twice-a-day summaries now: each network's hourly job as
//                                                    if a minute past the next 9 or 21 o'clock here; again for the next
//   http://127.0.0.1:8799/story?text=Hi              a story in Pine Street by quinn; &as=pat for pat, &path=/a.jpg for a picture
//   http://127.0.0.1:8799/avatar?as=pat&path=/a.jpg  gives pat (or alice, bob, carol, quinn) that picture, for faces in
//                                                    the feed, the stories row and viewer, and the hairline on a white one
//   http://127.0.0.1:8799/watch?hash=0x…             quinn watches one of frank's stories (his newest without a hash),
//                                                    for its Seen by; &like=1 likes it too
//   http://127.0.0.1:8799/story-reply?text=Hi        quinn replies to one of frank's stories (his newest without &hash=0x…),
//                                                    for the post's line in the feed, his Activity, and his notification
//   http://127.0.0.1:8799/end                        Pine Street's hourly job a day ahead, which ends every story
//   http://127.0.0.1:8799/say?text=Hi                quinn says it in Pine Street's Lobby (LOBBY=on); &as=pat for pat
//
// And to see what the app did, as another member would (carol in Cabin, quinn in Pine Street):
//   http://127.0.0.1:8799/feed?net=pine              the feed, newest first, one line per post
//   http://127.0.0.1:8799/thread?net=pine&hash=0x…   a post and its replies
//   http://127.0.0.1:8799/reports?net=pine           the admin's open reports
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import type { NetworkClient } from "./client.ts";
import { newPerson, startNetwork, TEST_PNG } from "./local.ts";
import type { Person, TestNetwork } from "./local.ts";
import type { Post } from "../src/protocol/api.ts";
import { nextSlot } from "../src/server/slots.ts";

// Fatline Dev's bundle ID, as Xcode builds it: FATLINE_BUNDLE_ID plus .dev. It comes from
// apple/Signing.local.xcconfig, or else apple-private/Private.xcconfig in a checkout that has one.
const DEV_BUNDLE = (() => {
  for (const path of ["../../apple/Signing.local.xcconfig", "../../apple-private/Private.xcconfig"]) {
    try {
      const config = readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
      const id = /^FATLINE_BUNDLE_ID[ \t]*=[ \t]*(\S+)/m.exec(config)?.[1];
      if (id) return `${id}.dev`;
    } catch {}
  }
  return "com.example.fatline.dev";
})();
const CONTROL = 8799;

// Each network gives out its own member numbers, so someone in two has a Person for each.
const alice = newPerson("alice");
const bob = newPerson("bob");
const carol = newPerson("carol");
const pat = newPerson("pat");
const quinn = newPerson("quinn");
const rosa = newPerson("rosa");
const frank = newPerson("frank");
const bobInWorkshop = newPerson("bob");
/** Who /join brings in next, one a call. */
const joiners = ["ivy", "jun", "kai", "lena"];

const cabin = await startNetwork({ port: 8787 });
// Pine Street also has the web app (WEB=on): http://localhost:8788 in a browser, once `npm run build:web` has run.
const pine = await startNetwork({ port: 8788, vars: { STORIES: "on", WEB: "on", LOBBY: "on" } });
const orchard = await startNetwork({ port: 8789 });
const workshop = await startNetwork({ port: 8790 });

/** Opens `person`'s account with `invite`, or the admin code, which makes the first the admin, and signs in. */
async function member(network: TestNetwork, person: Person, invite?: string) {
  const client = await network.open(person, invite);
  await client.signIn();
  return client;
}

/** The member number `username` has where `reader` is a member, or null before they've joined. */
async function fidOf(reader: NetworkClient, username: string): Promise<number | null> {
  return (await reader.members()).find((one) => one.username === username)?.fid ?? null;
}

const a = await member(cabin, alice);
// Feedback is on in Cabin and off in Pine Street, so the app offers @feedback in one and not the other.
await a.updateSettings({ name: "Cabin", feedback: true });
await a.createInvite({ code: "CABIN-2026", uses: null });
const b = await member(cabin, bob, "CABIN-2026");
const c = await member(cabin, carol, "CABIN-2026");
// One-use invites for the people the app opens accounts for at launch: frank, and gina on a second launch.
for (const code of ["FRANK-CABIN", "GINA-CABIN"]) await a.createInvite({ code, uses: 1, note: code.split("-")[0]!.toLowerCase() });
const dinner = await b.post({ text: "Dinner at 7? @carol", handles: new Map([["carol", carol.fid]]) });
const bread = await c.reply({ fid: bob.fid, hash: dinner }, { text: "In! Bringing bread" });
await a.reply({ fid: bob.fid, hash: dinner }, { text: "I’ll bring the wine." });
// A reply to a reply, so the feed's stack shows the post, Show more, carol's reply, and this.
await b.reply({ fid: carol.fid, hash: bread }, { text: "Sourdough, please." });
await a.like({ fid: bob.fid, hash: dinner });
await c.like({ fid: bob.fid, hash: dinner });
await a.post({ text: "Menu for tonight is on example.com/menu if you want to look ahead." });
// A link with the card its author's iPhone sent, picture and all, so the app leaves the link out of the text.
const trail = "https://example.com/ridge-trail";
const reopened = await a.post({ text: `The ridge trail reopened after the washout. ${trail}`, embeds: [{ url: trail }] });
await a.sendPreviews(reopened, [{ url: trail, title: "Ridge trail: open again", description: "The washout below the second switchback is repaired. Dogs on leads until May.", image: (await a.uploadImage(TEST_PNG, "image/png")).id }]);
await c.post({ text: "First frost on the porch this morning. The kettle is on if anyone is up early tomorrow and wants to walk the ridge before breakfast." });

const p = await member(pine, pat);
await p.updateSettings({ name: "Pine Street" });
await p.createInvite({ code: "PINE-2026", uses: null });
for (const code of ["FRANK-PINE", "GINA-PINE"]) await p.createInvite({ code, uses: 1, note: code.split("-")[0]!.toLowerCase() });
const q = await member(pine, quinn, "PINE-2026");
await p.post({ text: "Folding tables are in my garage if anyone needs them Saturday." });
await q.post({ text: "Is the Saturday swap still at the library, or did it move?" });
// Stories, for the row at the top of Pine Street's feed: a picture with a line, and two lines. pat
// answers quinn's first, for a reply to a story in the feed, with its line.
await p.story({ text: "Tables are up. Come by!", image: (await p.uploadImage(TEST_PNG, "image/png")).url });
const swap = await q.story({ text: "Swap moved to the school gym. 10 to 2." });
await q.story({ text: "Bring a bag." });
await p.post({ text: "Good call, the library was packed last time.", embeds: [{ post: { fid: quinn.fid, hash: swap } }] });

const r = await member(orchard, rosa);
await r.updateSettings({ name: "Orchard" });
await r.createInvite({ code: "ORCHARD-2026", uses: null });

// Workshop: frank runs it. This device of his opens his account with the admin code, names it and turns
// Feedback on, then lets bob in, whose app reports an error and who sends feedback. The phone comes in
// with the welcome-back link frank makes himself, below.
const f = await member(workshop, frank);
await f.updateSettings({ name: "Workshop", feedback: true });
await f.createInvite({ code: "WORKSHOP-2026", uses: null });
const w = await member(workshop, bobInWorkshop, "WORKSHOP-2026");
await w.reportError({ message: "The network answered 500.", request: "POST /messages", status: 500 }, { "fatline-app": "iphone/0.5" });
await w.post({ text: "@feedback The feed jumps to the top after I close a photo." });
// frank's own feedback, marked fixed and then answered from the admin pages, as an agent does once the
// build is out: the reply from feedback is in his Activity, and under his post.
const asked = await f.post({ text: "@feedback Tapping Home while I'm on it should go back to the top." });
const replyTo = async (admin: typeof f, hash: string, text: string) => {
  const pages = await admin.adminPages();
  await pages.submit(`/admin/feedback/${hash}/fixed`);
  return pages.submit(`/admin/feedback/${hash}/reply`, { reply: text });
};
await replyTo(f, asked, "Live in build 35: tap Home again to go to the top. Thanks!");
// Pictures in frank's Activity: the like shows his post's picture at the row's end, the reply shows its
// own in full with no line, and the quote says "Quoted post" beside his picture.
const bench = await f.post({ text: "", embeds: [{ url: (await f.uploadImage(TEST_PNG, "image/png")).url }] });
await w.like({ fid: frank.fid, hash: bench });
await w.reply({ fid: frank.fid, hash: bench }, { text: "", embeds: [{ url: (await w.uploadImage(TEST_PNG, "image/png")).url }] });
await w.post({ text: "", embeds: [{ post: { fid: frank.fid, hash: bench } }] });
// And a mention with two pictures, which swipe in a row as in the feed.
const shots = [await w.uploadImage(TEST_PNG, "image/png"), await w.uploadImage(TEST_PNG, "image/png")];
await w.post({ text: "@frank Two more from the bench", handles: new Map([["frank", frank.fid]]), embeds: shots.map((shot) => ({ url: shot.url })) });
/** A welcome-back link for frank in Workshop, which the phone opens to come in as its admin. Good once, for a day. */
const workshopLink = async () => `fatline://open?network=${encodeURIComponent(workshop.host)}&back=${(await f.welcomeBack(frank.fid)).code}`;
// And one in Cabin's feed, where frank is a member: carol's, answered by alice.
await replyTo(a, await c.post({ text: "@feedback Photos open sideways now and then." }), "Fixed in build 35. Thanks, carol!");

/** The time /digest last ran the hourly job as. Each run goes to the slot after it, since a device hears one summary a slot. */
let digestAt = Math.floor(Date.now() / 1000);
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const posters = { cabin: b, pine: q };
const storytellers = { pat: p, quinn: q };
// A few lines in Pine Street's Lobby to start (Settings › Labs › Lobby shows it), and quinn and pat there.
await q.say("morning all, who else is up this early");
await p.say("on the ferry, fog is unreal today");
await q.say("anyone around for lunch near the ferry?");
await p.lobby(0, true);
await q.lobby(0, true);
const readers = { cabin: c, pine: q };
// Readers show replies from feedback, as an app that says Fatline-Features: feedback-replies does.
for (const reader of Object.values(readers)) reader.features = "feedback-replies";
const admins = { cabin: a, pine: p };
const networks = { cabin, pine };
const invites = { cabin: "CABIN-2026", pine: "PINE-2026" };
const line = (post: Post) =>
  `${post.hash} @${post.fid}${post.parent ? ` reply to ${post.parent}` : ""}${post.deleted ? " (deleted)" : ""}: ${JSON.stringify(post.text)}` +
  post.embeds.map((embed) => ` [${embed.type}${"url" in embed && embed.url ? ` ${embed.url}` : ""}]`).join("") +
  ` replies ${post.replies} likes ${post.likes}\n`;
createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const net = url.searchParams.get("net") === "pine" ? "pine" : "cabin";
  const text = url.searchParams.get("text") ?? "Hello";
  const name = url.searchParams.get("who") === "gina" ? "gina" : "frank";
  /** The phone's person where `reader` is a member, once their launch has joined. */
  const whoIn = async (reader: NetworkClient) => {
    const fid = await fidOf(reader, name);
    if (fid === null) throw new Error(`${name} hasn't joined there yet`);
    return { name, fid };
  };
  /** `path`'s picture, uploaded by whoever posts it, for /mention and /answer. */
  const pictured = async (poster: typeof b) => {
    const path = url.searchParams.get("path");
    if (!path) return [];
    return [{ url: (await poster.uploadImage(readFileSync(path), path.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg")).url }];
  };
  try {
    switch (url.pathname) {
      case "/post": response.end(`posted ${await posters[net].post({ text })}\n`); break;
      case "/picture": {
        // A post with a picture from a file on this Mac, for checking pictures the way a network serves them (AVIF).
        const path = url.searchParams.get("path") ?? "";
        const type = path.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
        const image = await posters[net].uploadImage(readFileSync(path), type);
        response.end(`posted ${await posters[net].post({ text, embeds: [{ url: image.url }] })}\n`);
        break;
      }
      case "/story": {
        const teller = url.searchParams.get("as") === "pat" ? storytellers.pat : storytellers.quinn;
        const path = url.searchParams.get("path");
        const image = path
          ? (await teller.uploadImage(readFileSync(path), path.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg")).url
          : undefined;
        response.end(`story ${await teller.story({ text: url.searchParams.get("text") ?? (image ? undefined : "Hello"), image })}\n`);
        break;
      }
      case "/say": {
        // A line in Pine Street's Lobby, as quinn or &as=pat, who count as there for a minute.
        const speaker = url.searchParams.get("as") === "pat" ? storytellers.pat : storytellers.quinn;
        await speaker.lobby(0, true);
        response.end(`said ${(await speaker.say(url.searchParams.get("text") ?? "Hello")).id}\n`);
        break;
      }
      case "/avatar": {
        const who = url.searchParams.get("as") ?? "pat";
        const member = ({ alice: a, bob: b, carol: c, pat: p, quinn: q } as Record<string, typeof p>)[who];
        const path = url.searchParams.get("path");
        if (!member || !path) { response.end("needs as=alice|bob|carol|pat|quinn and path=\n"); break; }
        const upload = await member.uploadImage(readFileSync(path), path.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg");
        await member.updateProfile({ avatar: upload.id });
        response.end(`${who} has ${path}\n`);
        break;
      }
      case "/watch": {
        // Without a hash, frank's newest live story, as quinn sees the row.
        const phone = await whoIn(q);
        const hash = url.searchParams.get("hash")
          ?? (await q.stories()).people.find((person) => person.fid === phone.fid)?.stories.at(-1)?.hash ?? "";
        await q.seen(hash);
        if (url.searchParams.get("like") === "1") await q.like({ fid: phone.fid, hash });
        response.end(`quinn watched ${hash}\n`);
        break;
      }
      case "/story-reply": {
        const phone = await whoIn(q);
        const hash = url.searchParams.get("hash")
          ?? (await q.stories()).people.find((person) => person.fid === phone.fid)?.stories.at(-1)?.hash ?? "";
        response.end(`quinn replied ${await q.post({ text, embeds: [{ post: { fid: phone.fid, hash } }] })}\n`);
        break;
      }
      case "/end": {
        await pine.runHourly(Math.floor(Date.now() / 1000) + 25 * 60 * 60);
        // That run also ended everyone's sessions, the app's too, which signs in again by itself.
        await p.signIn();
        await q.signIn();
        response.end("ran Pine Street's hourly job a day ahead: every story has ended\n");
        break;
      }
      case "/reply": response.end(`replied ${await c.reply({ fid: bob.fid, hash: dinner }, { text })}\n`); break;
      case "/nest": response.end(`replied ${await a.reply({ fid: carol.fid, hash: bread }, { text })}\n`); break;
      case "/mention": {
        const who = await whoIn(posters[net]);
        response.end(`posted ${await posters[net].post({ text: `@${who.name} ${text}`, handles: new Map([[who.name, who.fid]]), embeds: await pictured(posters[net]) })}\n`);
        break;
      }
      case "/answer": {
        const who = await whoIn(readers[net]);
        const own = (await readers[net].feed()).posts.find((post) => post.fid === who.fid);
        if (!own) { response.statusCode = 404; response.end(`${who.name} hasn't posted there\n`); break; }
        response.end(`replied ${await readers[net].reply({ fid: own.fid, hash: own.hash }, { text: url.searchParams.get("text") ?? (url.searchParams.get("path") ? "" : text), embeds: await pictured(readers[net]) })}\n`);
        break;
      }
      case "/respond": {
        const target = (await readers[net].thread(url.searchParams.get("hash") ?? "")).post;
        response.end(`replied ${await readers[net].reply({ fid: target.fid, hash: target.hash }, { text })}\n`);
        break;
      }
      case "/quote": {
        // Quotes frank's newest post (with its pictures, if any), for "quoted your post" in Activity.
        const who = await whoIn(readers[net]);
        const own = (await readers[net].feed()).posts.find((post) => post.fid === who.fid);
        if (!own) { response.statusCode = 404; response.end(`${who.name} hasn't posted there\n`); break; }
        response.end(`quoted ${await readers[net].post({ text, embeds: [{ post: { fid: own.fid, hash: own.hash } }] })}\n`);
        break;
      }
      case "/join": {
        const username = joiners.shift();
        if (!username) throw new Error("Everyone /join brings in has joined");
        await member(networks[net], newPerson(username), invites[net]);
        response.end(`${username} joined ${net}\n`);
        break;
      }
      case "/delete": await b.remove(dinner); response.end("deleted the dinner post\n"); break;
      case "/error":
        await w.reportError({ message: text, request: url.searchParams.get("request") ?? "GET /feed", status: Number(url.searchParams.get("status") ?? 500) },
          { "fatline-app": "iphone/0.5" });
        response.end("bob's app reported an error to Workshop\n");
        break;
      case "/feedback": response.end(`posted ${await w.post({ text: `@feedback ${text}` })}\n`); break;
      case "/feedback-reply": {
        // As the network's admin: a fresh sign-in to the admin pages each time, since a demo runs for hours.
        const where = await replyTo(url.searchParams.get("net") === "cabin" ? a : f, url.searchParams.get("hash") ?? "", text);
        response.end(`${/message=feedback-replied/.test(where) ? "replied as feedback" : /message=feedback-gone/.test(where) ? "the post is gone: marked done, no reply" : `didn't reply: ${where}`}\n`);
        break;
      }
      case "/workshop-link": response.end(`xcrun simctl openurl booted "${await workshopLink()}"\n`); break;
      case "/remove": {
        const fid = Number(url.searchParams.get("fid"));
        if (url.searchParams.has("net") && fid) {
          await admins[net].removeMember(fid);
          response.end(`removed ${fid} from ${net}\n`);
        } else {
          const fid = await fidOf(r, "frank");
          if (fid === null) throw new Error("frank isn't in Orchard");
          await r.removeMember(fid);
          response.end("removed frank from Orchard\n");
        }
        break;
      }
      case "/feed": response.end((await readers[net].feed()).posts.map(line).join("")); break;
      case "/thread": {
        const thread = await readers[net].thread(url.searchParams.get("hash") ?? "");
        response.end([thread.post, ...thread.replies].map(line).join(""));
        break;
      }
      case "/reports": response.end(JSON.stringify(await admins[net].reports(), null, 2) + "\n"); break;
      case "/screenshots": {
        const rule = url.searchParams.get("rule");
        const screenshots = rule === "names" || rule === "posts" ? rule : "allowed";
        // Workshop is frank's own, for seeing that an admin's screenshots show everything.
        const workshopRule = url.searchParams.get("net") === "workshop";
        await (workshopRule ? f : admins[net]).updateSettings({ screenshots });
        response.end(`screenshots in ${workshopRule ? "workshop" : net}: ${screenshots}\n`);
        break;
      }
      case "/retention": {
        const days = url.searchParams.get("days");
        const retention = days === "14" ? "14 days" : days === "30" ? "30 days" : "forever";
        await admins[net].updateSettings({ retention });
        response.end(`${net} keeps posts: ${retention}\n`);
        break;
      }
      case "/digest": {
        digestAt = nextSlot(zone, digestAt) + 60;
        for (const network of [cabin, pine, orchard, workshop]) await network.runHourly(digestAt);
        response.end(`ran the hourly jobs as ${new Date(digestAt * 1000).toLocaleString()} (${zone})\n`);
        break;
      }
      default: response.statusCode = 404; response.end("unknown\n");
    }
  } catch (error) {
    response.statusCode = 500;
    response.end(`${error}\n`);
  }
}).listen(CONTROL, "127.0.0.1");

const firstLink = await workshopLink();
console.log(`Four networks are running: Cabin at ${cabin.host}, Pine Street at ${pine.host}, Orchard at ${orchard.host}, and
Workshop at ${workshop.host}, which frank runs.

Open Fatline Dev in the booted Simulator as frank (from apple/, after building it). It opens his accounts
in Cabin and Pine Street with their invites, a username each, and no passkey:

  xcrun simctl launch --terminate-running-process booted ${DEV_BUNDLE} \\
    -FatlineProfile demo -FatlineForgetNetworks YES \\
    -FatlineJoin "FRANK-CABIN@${cabin.host}=frank,FRANK-PINE@${pine.host}=frank"

Then bring the phone into Workshop, which frank runs, with the welcome-back link he made himself (good once;
/workshop-link makes another):

  xcrun simctl openurl booted "${firstLink}"

Orchard isn't on the phone: join it from Add Network with ORCHARD-2026@${orchard.host} and a username.

And a second launch as gina, with invites of her own:

  xcrun simctl launch --terminate-running-process booted ${DEV_BUNDLE} \\
    -FatlineProfile gina -FatlineForgetNetworks YES \\
    -FatlineJoin "GINA-CABIN@${cabin.host}=gina,GINA-PINE@${pine.host}=gina"

Each invite works once: Ctrl-C and start again for a fresh run.

Then change things with curl on http://127.0.0.1:${CONTROL}: /post?net=pine&text=Hi, /story?text=Hi, /end, /reply?text=Hi, /join?net=pine, /delete,
/retention?net=pine&days=14, /error?text=Hi and /feedback?text=Hi for Workshop's admin, /feedback-reply?hash=0x…&text=Hi, /remove, and /digest
for the twice-a-day summaries now. See them as another member would with /feed?net=pine, /thread?net=pine&hash=…,
and /reports?net=pine. Ctrl-C stops the networks.`);

process.once("SIGINT", async () => {
  await Promise.all([cabin.stop(), pine.stop(), orchard.stop(), workshop.stop()]);
  process.exit(0);
});
