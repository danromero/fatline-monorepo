/**
 * Generated pictures: what a member with no photo shows, a two-color gradient made from their username
 * with its first letter on top (docs/NETWORK.md, Pictures). Pure, with no DOM or Worker types, so the
 * web app and the server can share it. apple/Shared/GeneratedPicture.swift is the same rule, and both
 * are checked against network/test/picture-vectors.json.
 */

/** The letter's color, on every gradient, in light and dark. */
export const PICTURE_INK = "#FDFBF7";

/** The letter's size as a share of the circle's diameter, rounded to a whole pixel (`pictureLetterSize`). */
export const PICTURE_LETTER_SHARE = 0.42;

/** What the picture is made from: the username, lowercased, or without one the member number in decimal. */
export function pictureInput(username: string | null | undefined, fid: number | bigint): string {
  return username ? username.toLowerCase() : String(fid);
}

/** FNV-1a, 32-bit, over the input's UTF-8 bytes. */
export function pictureHash(input: string): number {
  let hash = 2166136261;
  for (const byte of new TextEncoder().encode(input)) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
  return hash;
}

/** The gradient's two hues, in degrees: the start's, then the end's, 30 to 89 degrees on from it. */
export function pictureHues(hash: number): [number, number] {
  const start = hash % 360;
  return [start, (start + 30 + ((hash >>> 9) % 60)) % 360];
}

/** An HSL color (hue in degrees, saturation and lightness from 0 to 1) as sRGB channels from 0 to 1, as CSS converts it. */
export function hslChannels(hue: number, saturation: number, lightness: number): [number, number, number] {
  const a = saturation * Math.min(lightness, 1 - lightness);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    return lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)];
}

/** sRGB channels from 0 to 1 as #RRGGBB, each rounded to the nearest of 0 to 255. */
export function hex(channels: [number, number, number]): string {
  return `#${channels.map((value) => Math.round(value * 255).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

/** The gradient's colors as #RRGGBB: the start, hsl(A, 62%, 54%), at the top left, and the end, hsl(B, 58%, 36%), at the bottom right. */
export function pictureColors(hash: number): [string, string] {
  const [start, end] = pictureHues(hash);
  return [hex(hslChannels(start, 0.62, 0.54)), hex(hslChannels(end, 0.58, 0.36))];
}

/** The letter on top: the input's first character, uppercased. */
export function pictureLetter(input: string): string {
  const first = input.codePointAt(0);
  return first === undefined ? "" : String.fromCodePoint(first).toUpperCase();
}

/** The letter's font size for a circle `diameter` across: 0.42 of it, to a whole pixel (44 → 18, 64 → 27, 96 → 40). */
export function pictureLetterSize(diameter: number): number {
  return Math.round(diameter * PICTURE_LETTER_SHARE);
}

/** Everything a client draws for one input. */
export interface GeneratedPicture {
  hash: number;
  hues: [number, number];
  colors: [string, string];
  letter: string;
}

export function generatedPicture(input: string): GeneratedPicture {
  const hash = pictureHash(input);
  return { hash, hues: pictureHues(hash), colors: pictureColors(hash), letter: pictureLetter(input) };
}
