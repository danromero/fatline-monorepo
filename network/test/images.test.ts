import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { imageURL } from "../src/protocol/messages.ts";
import { newPerson, TEST_PNG } from "../client/local.ts";
import { animation, gif, jpeg } from "./handmade.ts";
import { alice, bob, carol, findPost, now, rejects, useCabin } from "./fixtures.ts";

/** Uploads, signed image links, previews, avatars, and deleting pictures. Against the real Worker on a local D1, with a network of this file's own. */

const fixture = useCabin();
const { as, joined, devices } = fixture;

describe("images", () => {
  const gina = newPerson("gina");
  const text = new TextDecoder();

  /** Polls until `check` gives something, for work the server finishes after answering. */
  async function eventually<T>(check: () => Promise<T | null | undefined>): Promise<T> {
    for (let attempt = 0; attempt < 40; attempt++) {
      const found = await check();
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("It never happened");
  }

  /** Loads a signed link through the local server, as a device would. */
  const load = (link: string, accept = "image/webp,image/*") => fetch(link, { headers: { accept } });

  test("an upload is checked, and loses the text a camera or editor wrote", async () => {
    const image = await as(bob).uploadImage(TEST_PNG, "image/png");
    assert.deepEqual([image.url, image.width, image.height], [imageURL(fixture.network.host, image.id), 64, 48]);
    await rejects(as(bob).uploadImage(new TextEncoder().encode("not a picture"), "image/png"), 400, /JPEG, PNG, or GIF/);
    await rejects(as(bob).uploadImage(TEST_PNG, "image/jpeg"), 400, /type/);
    const huge = TEST_PNG.slice();
    new DataView(huge.buffer).setUint32(16, 4097);
    await rejects(as(bob).uploadImage(huge, "image/png"), 400, /4,096/);
    await rejects(as(bob).uploadImage(animation(1000, 51), "image/gif"), 400, /too many frames/);
  });

  test("a GIF loses its comments and other application blocks, and a JPEG what follows its end", async () => {
    for (const [file, type] of [[gif(), "image/gif"], [jpeg(), "image/jpeg"]] as const) {
      const image = await as(bob).uploadImage(file.original, type);
      const hash = await as(bob).post({ text: `Cleaned ${type}`, embeds: [{ url: image.url }] });
      const embed = findPost((await as(bob).feed()).posts, hash)!.embeds[0] as { full: string };
      assert.deepEqual(new Uint8Array(await (await load(embed.full)).arrayBuffer()), file.stripped, type);
      await as(bob).remove(hash);
    }
  });

  test("a member can upload 50 pictures a day", async () => {
    const nora = newPerson("nora");
    assert.equal(await joined(nora, (await as(alice).createInvite()).code), "approved");
    assert.equal(await as(nora).signIn(), "approved");
    for (let index = 0; index < 50; index++) await as(nora).uploadImage(TEST_PNG, "image/png");
    await rejects(as(nora).uploadImage(TEST_PNG, "image/png"), 429, /50 pictures in a day/);
    assert.ok(await as(bob).uploadImage(TEST_PNG, "image/png"), "it's per member");
  });

  test("a post with two images shows their sizes through signed links", async () => {
    const [first, second] = [await as(bob).uploadImage(TEST_PNG, "image/png"), await as(bob).uploadImage(TEST_PNG, "image/png")];
    const hash = await as(bob).post({ text: "Two pictures", embeds: [{ url: first.url }, { url: second.url }] });
    const post = findPost((await as(alice).feed()).posts, hash)!;
    assert.equal(post.embeds.length, 2);
    const [embed] = post.embeds;
    assert.ok(embed?.type === "image");
    assert.deepEqual([embed.url, embed.width, embed.height], [first.url, 64, 48]);

    const display = await load(embed.src);
    assert.equal(display.status, 200);
    assert.match(display.headers.get("content-type") ?? "", /^image\/(webp|png)$/);
    const original = await load(embed.full);
    assert.equal(original.headers.get("content-type"), "image/png");
    const bytes = new Uint8Array(await original.arrayBuffer());
    assert.ok(!text.decode(bytes).includes("secret place"), "the text chunk is gone");
    assert.equal((await load(embed.src)).status, 200, "a size made once is kept");

    await rejects(as(alice).post({ text: "Not mine", embeds: [{ url: first.url }] }), 400, /image/);
  });

  test("a post can have ten pictures, each the author's own, and two links besides", async () => {
    assert.equal((await as(carol).network()).maxPictures, 10);
    const pictures = await Promise.all(Array.from({ length: 10 }, () => as(carol).uploadImage(TEST_PNG, "image/png")));
    const embeds = [...pictures.map((picture) => ({ url: picture.url })), { url: "https://a.example/" }, { url: "https://b.example/" }];
    const hash = await as(carol).post({ text: "Ten pictures", embeds });
    const post = findPost((await as(alice).feed()).posts, hash)!;
    assert.deepEqual(post.embeds.map((embed) => embed.type), [...Array<string>(10).fill("image"), "link", "link"]);
    const sources = post.embeds.flatMap((embed) => (embed.type === "image" ? [embed.src] : []));
    assert.equal(new Set(sources).size, 10, "each picture has its own link");
    assert.equal((await load(sources[9]!)).status, 200);

    // One that isn't hers among them refuses the post.
    const theirs = await as(bob).uploadImage(TEST_PNG, "image/png");
    await rejects(as(carol).post({ text: "Not all mine", embeds: [...pictures.slice(0, 9).map((picture) => ({ url: picture.url })), { url: theirs.url }] }), 400, /image/);
  });

  test("an expired or altered link is refused", async () => {
    const post = (await as(alice).feed()).posts.find((candidate) => candidate.embeds[0]?.type === "image")!;
    const embed = post.embeds[0] as { src: string };
    const link = new URL(embed.src);
    const expired = new URL(link);
    expired.searchParams.set("e", String(now() - 10));
    assert.equal((await load(expired.toString())).status, 403);
    const altered = new URL(link);
    altered.pathname = altered.pathname.replace("/display", "/original");
    assert.equal((await load(altered.toString())).status, 403);
  });

  test("the server never reads a link's page, so a link has no preview until its author's app sends one", async () => {
    // A page no other test links, so only a fetch for this post could read it.
    const page = "https://menu.example/test/page.html?unread";
    const loads = fixture.network.outside.pageLoads;
    const image = await as(bob).uploadImage(TEST_PNG, "image/png");
    const hash = await as(bob).post({ text: "Menu", embeds: [{ url: image.url }, { url: page }] });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(findPost((await as(alice).feed()).posts, hash)!.embeds[1], { type: "link", url: page, preview: null });
    assert.equal(fixture.network.outside.pageLoads, loads, "the server never read the page");
  });

  test("a reply in activity comes with the pictures of the post it answers, and none of its other embeds", async () => {
    const image = await as(bob).uploadImage(TEST_PNG, "image/png");
    const hash = await as(bob).post({ text: "Garden", embeds: [{ url: image.url }, { url: "https://menu.example/test/page.html" }] });
    const reply = await as(carol).reply({ fid: bob.fid, hash }, { text: "Lovely" });
    const item = (await as(bob).activity()).items.find((found) => found.post.hash === reply)!;
    const embeds = item.parent!.embeds;
    assert.deepEqual(embeds.map((embed) => embed.type), ["image"]);
    const picture = embeds[0]!;
    assert.ok(picture.type === "image");
    assert.equal((await load(picture.src)).status, 200);
  });

  test("anyone can upload their own picture, and only their own", async () => {
    const code = await as(alice).createInvite({ code: "PICTURES" });
    await joined(gina, code.code);
    assert.equal(await as(gina).signIn(), "approved");
    assert.equal((await as(alice).members()).find((member) => member.fid === gina.fid)?.avatar, null, "the server fetches no picture");

    const picture = await as(bob).uploadImage(TEST_PNG, "image/png");
    const me = await as(bob).updateProfile({ avatar: picture.id });
    assert.ok(me.avatar && me.ownAvatar);
    assert.equal((await load(me.avatar)).status, 200);
    await rejects(as(gina).updateProfile({ avatar: picture.id }), 400, /image/);
    const back = await as(bob).updateProfile({ avatar: "farcaster" });
    assert.deepEqual([back.avatar, back.ownAvatar], [null, false]);
  });

  test("replacing an avatar deletes the old picture", async () => {
    const first = await as(bob).updateProfile({ avatar: (await as(bob).uploadImage(TEST_PNG, "image/png")).id });
    assert.equal((await load(first.avatar!)).status, 200);
    const second = await as(bob).updateProfile({ avatar: (await as(bob).uploadImage(TEST_PNG, "image/png")).id });
    assert.equal((await load(first.avatar!)).status, 404, "the old one is gone");
    assert.equal((await load(second.avatar!)).status, 200);
    await as(bob).updateProfile({ avatar: "farcaster" });
    assert.equal((await load(second.avatar!)).status, 404);
  });

  test("an app sends its post's previews, and only that post shows them", async () => {
    // A page no other test links, so only a fetch for this post could read it.
    const page = "https://menu.example/test/page.html?supper";
    const loads = fixture.network.outside.pageLoads;
    const hash = await as(bob).post({ text: "Supper", embeds: [{ url: page }] });
    const linkOf = async (viewer: typeof alice, post: string) => {
      const embed = findPost((await as(viewer).feed()).posts, post)!.embeds[0]!;
      return embed.type === "link" ? embed : null;
    };
    assert.equal((await linkOf(alice, hash))!.preview, null);

    const picture = await as(bob).uploadImage(TEST_PNG, "image/png");
    await as(bob).sendPreviews(hash, [{ url: page, title: "Supper at the Cabin", description: "Soup, then pie.", image: picture.id }]);
    const preview = (await linkOf(alice, hash))!.preview!;
    assert.deepEqual([preview.title, preview.description], ["Supper at the Cabin", "Soup, then pie."]);
    assert.equal((await load(preview.image!)).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(fixture.network.outside.pageLoads, loads, "the server never read the page");

    // Only its author, only its own links, and nobody else's post of the same link shows it.
    await rejects(as(carol).sendPreviews(hash, [{ url: page, title: "Not yours" }]), 403);
    await rejects(as(bob).sendPreviews(hash, [{ url: "https://elsewhere.example/", title: "Elsewhere" }]), 400, /own links/);
    await rejects(as(bob).sendPreviews(hash, [{ url: page, image: (await as(carol).uploadImage(TEST_PNG, "image/png")).id }]), 400, /isn't on this network/);
    await rejects(as(bob).sendPreviews(hash, [{ url: page, title: "Hidden\u200Btext" }]), 400, /invisible/);
    const same = await as(carol).post({ text: "Same link", embeds: [{ url: page }] });
    assert.equal((await linkOf(alice, same))!.preview, null);

    // Deleting the post lets its preview's picture go.
    await as(bob).remove(hash);
    assert.equal((await load(preview.image!)).status, 404);
  });

  test("an app can upload its member's Farcaster picture itself", async () => {
    const picture = await as(carol).uploadImage(TEST_PNG, "image/png");
    const member = await as(carol).updateProfile({ farcasterPicture: picture.id });
    assert.ok(member.avatar);
    assert.equal(member.ownAvatar, false, "it's their Farcaster picture, not one they chose here");
    await rejects(as(carol).updateProfile({ farcasterPicture: (await as(bob).uploadImage(TEST_PNG, "image/png")).id }), 400, /isn't on this network/);
    // Replacing it lets the old one go.
    await as(carol).updateProfile({ farcasterPicture: (await as(carol).uploadImage(TEST_PNG, "image/png")).id });
    assert.equal((await load(member.avatar!)).status, 404);
  });

  test("a GIF over 1 MB can't be a member's picture", async () => {
    // 80,000 one-pixel frames, about 1.2 MB. Fine in a post, too large beside every post.
    const large = await as(carol).uploadImage(animation(1, 80_000), "image/gif");
    await rejects(as(carol).updateProfile({ avatar: large.id }), 400, /at most 1 MB/);
    await rejects(as(carol).updateProfile({ farcasterPicture: large.id }), 400, /at most 1 MB/);
    const small = await as(carol).updateProfile({ avatar: (await as(carol).uploadImage(animation(1, 30), "image/gif")).id });
    assert.ok(small.ownAvatar);
    assert.equal((await (await load(small.avatar!)).arrayBuffer()).byteLength, animation(1, 30).length, "a small one still moves");
    await as(carol).updateProfile({ avatar: "farcaster" });
  });

  test("deleting a post deletes its images", async () => {
    const image = await as(bob).uploadImage(TEST_PNG, "image/png");
    const hash = await as(bob).post({ text: "Short-lived", embeds: [{ url: image.url }] });
    const embed = findPost((await as(bob).feed()).posts, hash)!.embeds[0] as { full: string };
    await as(bob).remove(hash);
    assert.equal((await load(embed.full)).status, 404);
  });

  test("removing a member deletes their files", async () => {
    const image = await as(gina).uploadImage(TEST_PNG, "image/png");
    const hash = await as(gina).post({ text: "Mine", embeds: [{ url: image.url }] });
    const embed = findPost((await as(alice).feed()).posts, hash)!.embeds[0] as { full: string };
    const avatar = (await as(gina).updateProfile({ avatar: (await as(gina).uploadImage(TEST_PNG, "image/png")).id })).avatar!;
    await as(alice).removeMember(gina.fid);
    assert.equal((await load(embed.full)).status, 404);
    assert.equal((await load(avatar)).status, 404);
  });
});
