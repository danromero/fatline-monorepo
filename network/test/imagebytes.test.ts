import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { firstFrame, sizeProblem, sniff, stripMetadata } from "../src/server/imagebytes.ts";
import { animation, gif, jpeg, png, SECRET } from "./handmade.ts";

/** Taking out what a camera or editor wrote, on files built byte by byte. */

const holds = (file: Uint8Array, value: string) => new TextDecoder("latin1").decode(file).includes(value);

describe("cleaning images", () => {
  test("a JPEG loses its EXIF and everything after its end marker", () => {
    const { original, stripped } = jpeg();
    assert.deepEqual(sniff(original), { type: "image/jpeg", width: 3, height: 2 });
    const cleaned = stripMetadata(original, "image/jpeg");
    assert.deepEqual(cleaned, stripped);
    assert.ok(!holds(cleaned, SECRET));
    assert.deepEqual(sniff(cleaned), { type: "image/jpeg", width: 3, height: 2 });
  });

  test("a JPEG with no end marker keeps all of its picture", () => {
    const { stripped } = jpeg();
    const cut = stripped.subarray(0, stripped.length - 2);
    assert.deepEqual(stripMetadata(cut, "image/jpeg"), cut);
  });

  test("a JPEG's fill bytes don't let its EXIF through, before the first scan or between scans", () => {
    const { original, stripped } = jpeg();
    // FF D8, then an extra FF before the JFIF marker, as decoders allow.
    const filled = Uint8Array.from([...original.subarray(0, 2), 0xff, ...original.subarray(2)]);
    assert.deepEqual(stripMetadata(filled, "image/jpeg"), stripped);
    assert.ok(!holds(stripMetadata(filled, "image/jpeg")!, SECRET));
    // EXIF and a comment between the scans go too.
    const exif = [0xff, 0xe1, 0, 2 + 6 + SECRET.length, ...Array.from(`Exif\0\0${SECRET}`, (character) => character.charCodeAt(0))];
    const comment = [0xff, 0xfe, 0, 2 + SECRET.length, ...Array.from(SECRET, (character) => character.charCodeAt(0))];
    const secondScan = stripped.findLastIndex((byte, index) => byte === 0xff && stripped[index + 1] === 0xda);
    const between = Uint8Array.from([...stripped.subarray(0, secondScan), ...exif, ...comment, ...stripped.subarray(secondScan)]);
    assert.deepEqual(stripMetadata(between, "image/jpeg"), stripped);
    // Stray bytes between segments, which decoders skip, are dropped with what follows them kept.
    const jfifEnd = 2 + 18;
    const stray = Uint8Array.from([...stripped.subarray(0, jfifEnd), 0x00, ...Array.from(SECRET, (character) => character.charCodeAt(0)), ...stripped.subarray(jfifEnd)]);
    assert.deepEqual(stripMetadata(stray, "image/jpeg"), stripped);
  });

  test("a JPEG keeps its color profile and plain JFIF, and loses a JFIF thumbnail and makers' blocks", () => {
    const { stripped } = jpeg();
    const segment = (marker: number, data: number[]) => [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff, ...data];
    const text = (value: string) => Array.from(value, (character) => character.charCodeAt(0));
    const icc = segment(0xe2, [...text("ICC_PROFILE\0"), 1, 1, 0, 0]);
    const thumbnail = segment(0xe0, [...text("JFXX\0"), 0x10, ...text(SECRET)]);
    const maker = segment(0xeb, text(SECRET));
    const file = Uint8Array.from([...stripped.subarray(0, 2), ...icc, ...thumbnail, ...maker, ...stripped.subarray(2)]);
    const cleaned = stripMetadata(file, "image/jpeg")!;
    assert.deepEqual(cleaned, Uint8Array.from([...stripped.subarray(0, 2), ...icc, ...stripped.subarray(2)]));
    assert.ok(!holds(cleaned, SECRET));
  });

  test("a JPEG or PNG that can't be read is refused, not kept as it came", () => {
    const { original } = jpeg();
    // A segment longer than the file.
    const long = original.slice(0, 40);
    assert.equal(stripMetadata(long, "image/jpeg"), null);
    // A marker with no length where a segment should be, and a file that ends before any picture.
    assert.equal(stripMetadata(Uint8Array.from([0xff, 0xd8, 0xff, 0xd0, 0xff, 0xd9]), "image/jpeg"), null);
    assert.equal(stripMetadata(Uint8Array.from([0xff, 0xd8, 0x00, 0xff, 0xe1, 0, 4, 1, 2]), "image/jpeg"), null);
    const png1 = png().original;
    // A chunk that runs past the end, and a PNG with no IEND.
    const cut = png1.slice();
    new DataView(cut.buffer).setUint32(33, 0xffff);
    assert.equal(stripMetadata(cut, "image/png"), null);
    assert.equal(stripMetadata(png().stripped.subarray(0, png().stripped.length - 12), "image/png"), null);
  });

  test("a PNG keeps what it draws with and loses unknown chunks", () => {
    const { stripped } = png();
    const chunk = (name: string, data: number[]) => [0, 0, 0, data.length, ...Array.from(name, (character) => character.charCodeAt(0)), ...data, 0, 0, 0, 0];
    const header = stripped.subarray(0, 33);
    const rest = stripped.subarray(33);
    const srgb = chunk("sRGB", [0]);
    const file = Uint8Array.from([...header, ...srgb, ...chunk("prVt", Array.from(SECRET, (character) => character.charCodeAt(0))), ...chunk("eXIf", [1, 2]), ...rest]);
    assert.deepEqual(stripMetadata(file, "image/png"), Uint8Array.from([...header, ...srgb, ...rest]));
  });

  test("a PNG loses its text chunks and anything after IEND", () => {
    const { original, stripped } = png();
    assert.equal(sniff(original)?.type, "image/png");
    assert.deepEqual(stripMetadata(original, "image/png"), stripped);
  });

  test("a GIF keeps its frames, timing, and loop count, and loses comments, other application blocks, and its tail", () => {
    const { original, stripped } = gif();
    assert.deepEqual(sniff(original), { type: "image/gif", width: 1, height: 1 });
    const cleaned = stripMetadata(original, "image/gif");
    assert.deepEqual(cleaned, stripped);
    assert.ok(!holds(cleaned, SECRET) && !holds(cleaned, "XMP"));
    assert.ok(holds(cleaned, "NETSCAPE2.0"));
    assert.deepEqual(stripMetadata(cleaned, "image/gif"), cleaned, "cleaning twice changes nothing");
  });

  test("a GIF stops at anything it can't read, and still ends with a trailer", () => {
    const { stripped } = gif();
    const body = stripped.subarray(0, stripped.length - 1);
    const garbage = Uint8Array.from([...body, 0x99, ...Array.from(SECRET, (character) => character.charCodeAt(0))]);
    assert.deepEqual(stripMetadata(garbage, "image/gif"), stripped);

    // A comment cut off before its last block goes, with whatever follows.
    const cut = Uint8Array.from([...body, 0x21, 0xfe, 20, ...Array.from(SECRET, (character) => character.charCodeAt(0))]);
    assert.deepEqual(stripMetadata(cut, "image/gif"), stripped);
  });

  test("a GIF's first frame alone is a GIF that doesn't move", () => {
    const { stripped } = gif();
    const still = firstFrame(stripped)!;
    assert.deepEqual(sniff(still), sniff(stripped));
    // Its header and color table, the first frame's timing and image, and the trailer: no loop, no second frame.
    const [header, timing, frame] = [13 + 6, 8, 15];
    const loop = 19;
    assert.deepEqual(still, Uint8Array.from([...stripped.subarray(0, header), ...stripped.subarray(header + loop, header + loop + timing + frame), 0x3b]));
    assert.deepEqual(firstFrame(still), still, "the same twice");
    assert.deepEqual(stripMetadata(still, "image/gif"), still);
    assert.equal(firstFrame(animation(10, 3))!.length, animation(10, 1).length);
    // One with no whole image has no first frame.
    assert.equal(firstFrame(stripped.subarray(0, header + loop + timing + 5)), null);
  });

  test("pictures are at most 4,096 pixels a side, and GIFs 1,280 and 50 million pixels of frames", () => {
    const problem = (bytes: Uint8Array) => sizeProblem(bytes, sniff(bytes)!);
    const tall = png().stripped.slice();
    new DataView(tall.buffer).setUint32(20, 4097);
    assert.equal(problem(tall), "picture-too-wide");
    new DataView(tall.buffer).setUint32(20, 4096);
    assert.equal(problem(tall), null);

    assert.equal(problem(animation(1280, 30)), null);
    assert.equal(problem(animation(1281, 1)), "gif-too-wide");
    assert.equal(problem(animation(1000, 50)), null, "exactly 50 million");
    assert.equal(problem(animation(1000, 51)), "gif-too-long");
    assert.equal(problem(animation(500, 201)), "gif-too-long");

    // A frame bigger than the GIF it's in counts at its own size.
    const sneaky = animation(100, 1);
    new DataView(sneaky.buffer).setUint16(13 + 6 + 5, 4000, true);
    assert.equal(problem(sneaky), "gif-too-wide");
  });
});
