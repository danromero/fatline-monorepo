/**
 * Reading and cleaning image files byte by byte: what a JPEG, PNG, or GIF says it is, and the same
 * file without what a camera or editor wrote alongside the picture. Nothing here decodes pixels.
 */

export type ImageType = "image/jpeg" | "image/png" | "image/gif";

/** The longest side a picture can have. The Mac app sends 2,048 at most. */
export const MAX_SIDE = 4096;
/** GIFs are never resized, so every app gets the whole file, avatars included. */
export const MAX_GIF_SIDE = 1280;
/** Every frame's pixels added up: about 200 frames of a 500-pixel GIF. Past this, playing it takes too much memory. */
export const MAX_GIF_PIXELS = 50_000_000;
/** A GIF as a member's picture loads whole beside every post of theirs, so it's far smaller than one in a post. */
export const MAX_AVATAR_GIF_BYTES = 1024 * 1024;

/** The format and size an image's header gives, or null if it isn't a JPEG, PNG, or GIF. */
export function sniff(bytes: Uint8Array): { type: ImageType; width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length > 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && view.getUint32(12) === 0x49484452) {
    return { type: "image/png", width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes.length > 10 && String.fromCharCode(...bytes.subarray(0, 6)).match(/^GIF8[79]a$/)) {
    return { type: "image/gif", width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1]!;
      if (marker === 0xff) { at += 1; continue; }
      const length = view.getUint16(at + 2);
      // Start-of-frame markers carry the size. C4, C8, and CC are other things.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: "image/jpeg", width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
      }
      at += 2 + length;
    }
  }
  return null;
}

/** Why a picture is too large to take, as an error code (http.ts), or null when it isn't. */
export function sizeProblem(bytes: Uint8Array, image: { type: ImageType; width: number; height: number }): "picture-too-wide" | "gif-too-wide" | "gif-too-long" | null {
  if (image.width > MAX_SIDE || image.height > MAX_SIDE) return "picture-too-wide";
  if (image.type !== "image/gif") return null;
  const tooWide = "gif-too-wide";
  if (image.width > MAX_GIF_SIDE || image.height > MAX_GIF_SIDE) return tooWide;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pixels = 0;
  for (const block of gifBlocks(bytes)) {
    if (block.label !== IMAGE) continue;
    const [width, height] = [view.getUint16(block.start + 5, true), view.getUint16(block.start + 7, true)];
    if (width > MAX_GIF_SIDE || height > MAX_GIF_SIDE) return tooWide;
    pixels += width * height;
    if (pixels > MAX_GIF_PIXELS) return "gif-too-long";
  }
  return null;
}

/**
 * Takes out what a camera or editor wrote alongside the picture: EXIF and XMP in a JPEG, which can
 * hold where it was taken, text and EXIF chunks in a PNG, and comments and application blocks in a
 * GIF. Anything after the end of the picture goes too. A JPEG or PNG keeps only the parts it needs to
 * draw, so nothing unknown slips through, and one that can't be read is null, to be refused: keeping
 * the rest as it is would keep whatever it hid. Apps should turn a photo upright before uploading,
 * since the EXIF orientation goes.
 */
export function stripMetadata(bytes: Uint8Array, type: ImageType): Uint8Array | null {
  if (type === "image/jpeg") return stripJPEG(bytes);
  if (type === "image/png") return stripPNG(bytes);
  return stripGIF(bytes);
}

// MARK: JPEG

/**
 * The segments a JPEG keeps: frames (every SOFn), Huffman and arithmetic tables, quantization tables,
 * restart intervals, a scan's line count, scans, Adobe's color transform (APP14), and APP2, where the
 * color profile is. APP0 stays only as plain JFIF, since JFXX can carry a thumbnail of the original.
 * Everything else goes: APP1 (EXIF, XMP), APP13 (IPTC), comments, makers' blocks, and anything unknown.
 */
const JPEG_KEEP = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcc, 0xcd, 0xce, 0xcf,
  0xda, 0xdb, 0xdc, 0xdd, 0xe2, 0xee,
]);
const JFIF = [0x4a, 0x46, 0x49, 0x46, 0x00];
/** A JFIF APP0 with no thumbnail: its length field, "JFIF\0", a version, units, densities, and two zero sizes. */
const plainJFIF = (bytes: Uint8Array, at: number, length: number) =>
  length === 16 && JFIF.every((byte, index) => bytes[at + 4 + index] === byte) && bytes[at + 16] === 0 && bytes[at + 17] === 0;

/**
 * A JPEG with only the segments it draws with, walking every marker to the end of the picture, and
 * between scans too, so nothing rides along after the first scan. Fill bytes and stray bytes are
 * skipped and dropped, as decoders skip them. Null if a segment runs past the end, a marker is where
 * it can't be, or the file ends before its picture does. A picture cut off in its scan data keeps
 * what's there, as a decoder would show it.
 */
function stripJPEG(bytes: Uint8Array): Uint8Array | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let at = 2;
  for (;;) {
    // Stray bytes before a marker, which decoders skip with a warning, go too.
    while (at < bytes.length && bytes[at] !== 0xff) at += 1;
    while (bytes[at + 1] === 0xff) at += 1;
    const marker = bytes[at + 1];
    if (marker === undefined) return null;
    // The end of the picture. What follows, such as a gain map, can carry EXIF of its own.
    if (marker === 0xd9) return concat([...parts, bytes.subarray(at, at + 2)]);
    // Markers with no length belong inside scan data or at the start, nowhere here.
    if (marker === 0x00 || marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) return null;
    if (at + 4 > bytes.length) return null;
    const length = view.getUint16(at + 2);
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) return null;
    if (JPEG_KEEP.has(marker) || (marker === 0xe0 && plainJFIF(bytes, at, length))) parts.push(bytes.subarray(at, end));
    at = end;
    if (marker !== 0xda) continue;
    // Scan data runs to the next marker: an FF that isn't a stuffed zero or a restart.
    const data = at;
    while (at + 1 < bytes.length && !(bytes[at] === 0xff && bytes[at + 1] !== 0x00 && !(bytes[at + 1]! >= 0xd0 && bytes[at + 1]! <= 0xd7))) at += 1;
    if (at + 1 >= bytes.length) return concat([...parts, bytes.subarray(data)]);
    parts.push(bytes.subarray(data, at));
  }
}

// MARK: PNG

/**
 * The chunks a PNG keeps: the critical ones, transparency, color (gamma, chromaticities, sRGB, the ICC
 * profile, HDR's cICP, mDCV, and cLLI), significant bits, pixel size, background, and APNG's frames.
 * Everything else goes: text, EXIF, times, and anything unknown.
 */
const PNG_KEEP = new Set([
  "IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "cICP", "mDCV", "cLLI", "sBIT", "pHYs", "bKGD",
  "acTL", "fcTL", "fdAT",
]);

/** A PNG with only the chunks it draws with, through IEND. Null if a chunk runs past the end, or there's no IEND. */
function stripPNG(bytes: Uint8Array): Uint8Array | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const end = at + 12 + view.getUint32(at);
    if (end > bytes.length) return null;
    const name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (PNG_KEEP.has(name)) parts.push(bytes.subarray(at, end));
    // IEND is the last chunk. Anything after it isn't part of the picture.
    if (name === "IEND") return concat(parts);
    at = end;
  }
  return null;
}

// MARK: GIF

const NETSCAPE = Array.from("NETSCAPE2.0", (character) => character.charCodeAt(0));
const TRAILER = Uint8Array.of(0x3b);

/**
 * A GIF without its comments or application blocks, which carry XMP, color profiles, and whatever
 * else an editor puts there. The NETSCAPE2.0 block, which says how many times to loop, stays, rebuilt
 * from its loop count alone. Anything after the trailer goes, and so does anything this can't read,
 * where a decoder would stop too.
 */
function stripGIF(bytes: Uint8Array) {
  const parts: Uint8Array[] = [bytes.subarray(0, gifHeaderEnd(bytes))];
  for (const block of gifBlocks(bytes)) {
    if (block.label === APPLICATION) {
      const loop = loopBlock(bytes.subarray(block.start + 2, block.end));
      if (loop) parts.push(loop);
    } else if (block.label !== COMMENT) {
      // Images, graphic control, which times each frame, and plain text, which draws on the picture.
      parts.push(bytes.subarray(block.start, block.end));
    }
  }
  parts.push(TRAILER);
  return concat(parts);
}

/**
 * A GIF's first frame alone, as a GIF that doesn't move: its header, the graphic control before its
 * first image, which says which color is clear, and that image. Null if it has no whole image.
 */
export function firstFrame(bytes: Uint8Array): Uint8Array | null {
  let control: Uint8Array | null = null;
  for (const block of gifBlocks(bytes)) {
    if (block.label === GRAPHIC_CONTROL) control = bytes.subarray(block.start, block.end);
    if (block.label !== IMAGE) continue;
    return concat([bytes.subarray(0, gifHeaderEnd(bytes)), ...(control ? [control] : []), bytes.subarray(block.start, block.end), TRAILER]);
  }
  return null;
}

/** Where a GIF's header and logical screen descriptor end, with the global color table when there is one. */
const gifHeaderEnd = (bytes: Uint8Array) => 13 + colorTableSize(bytes[10] ?? 0);

/** An image block's label here, which no extension uses. */
const IMAGE = -1;
const GRAPHIC_CONTROL = 0xf9;
const COMMENT = 0xfe;
const APPLICATION = 0xff;

/**
 * A GIF's blocks after its header, each whole: images, labelled IMAGE, and extensions, labelled with
 * their own label. Stops at the trailer, at a block cut off by the end of the file, or at anything
 * that isn't a GIF block, where a decoder would stop too.
 */
function* gifBlocks(bytes: Uint8Array): Generator<{ label: number; start: number; end: number }> {
  let at = gifHeaderEnd(bytes);
  while (at < bytes.length) {
    let block: { label: number; start: number; end: number | null };
    if (bytes[at] === 0x2c && at + 10 <= bytes.length) {
      // An image: its descriptor, a local color table, the LZW code size, then its data.
      block = { label: IMAGE, start: at, end: blocksEnd(bytes, at + 10 + colorTableSize(bytes[at + 9]!) + 1) };
    } else if (bytes[at] === 0x21 && at + 2 <= bytes.length) {
      block = { label: bytes[at + 1]!, start: at, end: blocksEnd(bytes, at + 2) };
    } else {
      return;
    }
    if (block.end === null) return;
    yield { label: block.label, start: block.start, end: block.end };
    at = block.end;
  }
}

/** The bytes a color table takes, from the packed field that says whether there is one and its size. */
function colorTableSize(packed: number) {
  return packed & 0x80 ? 3 * (1 << ((packed & 0x07) + 1)) : 0;
}

/** Where a run of data sub-blocks ends, just past the empty one that closes it, or null if the file ends first. */
function blocksEnd(bytes: Uint8Array, from: number): number | null {
  let at = from;
  while (at < bytes.length) {
    const size = bytes[at]!;
    at += 1 + size;
    if (size === 0) return at;
  }
  return null;
}

/** The NETSCAPE2.0 block made again from just its loop count, or null for any other application block. */
function loopBlock(blocks: Uint8Array): Uint8Array | null {
  // An 11-byte name, then a 3-byte sub-block: 1, and the count, low byte first.
  if (blocks[0] !== 11 || NETSCAPE.some((byte, index) => blocks[1 + index] !== byte)) return null;
  if (blocks[12] !== 3 || blocks[13] !== 1) return null;
  return Uint8Array.of(0x21, 0xff, 11, ...NETSCAPE, 3, 1, blocks[14]!, blocks[15]!, 0);
}

export function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
