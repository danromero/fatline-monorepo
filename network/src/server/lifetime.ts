// What's left of an invite, in words, for its page. On its own so the tests can read it without the Worker's types.

/** "December 1", as the server's clock has it. */
const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** What's left of an invite, under the steps, or empty when it works any number of times for ever. */
export function lifetime(usesLeft: number | null, expires: number | null): string {
  const until = expires === null ? "" : `until ${day(expires)}`;
  if (usesLeft === 1) return `This invite works once${until ? `, ${until}` : ""}.`;
  if (usesLeft !== null) return `This invite works ${usesLeft} more times${until ? `, ${until}` : ""}.`;
  return until ? `This invite works ${until}.` : "";
}
