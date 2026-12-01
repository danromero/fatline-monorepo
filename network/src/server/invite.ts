import interRegular from "./fonts/Inter-Regular.woff2";
import interSemiBold from "./fonts/Inter-SemiBold.woff2";

/**
 * The fonts the invite link's page serves from the Worker itself (invitelink.ts), and where it sends a
 * Mac for the app. The secret invite page at `/<INVITE_PATH>/invite`, which told people to download the
 * Mac app and wait under Requests, went with join requests.
 */

export const PUBLIC_DOWNLOAD = "https://github.com/danromero/fatline-monorepo/releases/latest/download/Fatline.dmg";
export const FONTS: Record<string, ArrayBuffer> = { "Inter-Regular.woff2": interRegular, "Inter-SemiBold.woff2": interSemiBold };

/** One of the page's fonts, kept for a year, or null when `file` isn't one. */
export function fontResponse(file: string): Response | null {
  const font = FONTS[file];
  if (!font) return null;
  return new Response(font, {
    headers: { "content-type": "font/woff2", "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" },
  });
}
