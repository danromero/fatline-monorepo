const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** How long ago, as short as a feed needs: now, 4m, 2h, Mon, Nov 25. Times are Unix seconds. */
export function ago(time: number, now: number): string {
  const seconds = Math.max(0, now - time);
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  const date = new Date(time * 1000);
  return seconds < 7 * 86400 ? DAYS[date.getDay()]! : `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

/**
 * How long a reply to a story has left, for its line: "gone in 3h", "gone in 40m". Empty once it's ended,
 * or for a post that doesn't end (Post.ends; the owner, November 30, 2026). As the iPhone's NetworkStories.goneIn.
 */
export function goneIn(ends: number | undefined, now: number): string {
  if (ends === undefined || ends <= now) return "";
  const left = ends - now;
  return left >= 3600 ? `gone in ${Math.floor((left + 1800) / 3600)}h` : `gone in ${Math.max(1, Math.floor(left / 60))}m`;
}

/** "9:41 AM · November 25", for an opened post. */
export function stamp(time: number): string {
  const date = new Date(time * 1000);
  const hour = date.getHours() % 12 || 12;
  return `${hour}:${String(date.getMinutes()).padStart(2, "0")} ${date.getHours() < 12 ? "AM" : "PM"} · ${LONG[date.getMonth()]} ${date.getDate()}`;
}

/** "November 12", for when someone joined. */
export const day = (time: number) => `${LONG[new Date(time * 1000).getMonth()]} ${new Date(time * 1000).getDate()}`;

/** "Nov 28", for What's New's small line. */
export const shortDay = (time: number) => `${MONTHS[new Date(time * 1000).getMonth()]} ${new Date(time * 1000).getDate()}`;
