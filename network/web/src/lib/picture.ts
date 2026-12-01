import { generatedPicture, pictureInput, pictureLetterSize } from "../../../src/protocol/pictures.ts";

/** What a member with no photo shows instead (docs/NETWORK.md, Pictures): its letter, and the styles that draw it at `size`. */
export interface PictureLook {
  letter: string;
  style: { backgroundImage: string; fontSize: string };
}

/** A member's generated picture, from their username, or their member number without one. */
export function pictureLook(username: string | null | undefined, fid: number, size: number): PictureLook {
  const { colors, letter } = generatedPicture(pictureInput(username, fid));
  return { letter, style: { backgroundImage: `linear-gradient(135deg, ${colors[0]}, ${colors[1]})`, fontSize: `${pictureLetterSize(size)}px` } };
}
