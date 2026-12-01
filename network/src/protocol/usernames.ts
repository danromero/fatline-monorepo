/**
 * Usernames on a network that keeps its own accounts, with no Farcaster behind them
 * (design/relaunch-plan.md, A1). A name is the lowercase letters a to z, digits and hyphens, 1 to 20
 * characters, starting and ending with a letter or a digit, so `@name` reads as one mention wherever
 * it's written. It's one person's per network, whatever its case.
 */

export const MAX_USERNAME = 20;

/** Names nobody can take: the ones the apps and the network already give a meaning. */
export const RESERVED_USERNAMES: readonly string[] = ["admin", "everyone", "fatline", "feedback"];

/** Why a name can't be a username. `taken` is the server's to say: it's the one that knows who has it. */
export type UsernameProblem = "empty" | "too-long" | "characters" | "hyphen" | "reserved" | "taken";

/** A typed name as it's kept and compared: trimmed, without a leading @, lowercase. */
export function usernameKey(typed: string): string {
  return typed.trim().replace(/^@/, "").toLowerCase();
}

/** Why `name`, as `usernameKey` gives it, can't be a username, or null when it can. */
export function usernameProblem(name: string): Exclude<UsernameProblem, "taken"> | null {
  if (name === "") return "empty";
  if ([...name].length > MAX_USERNAME) return "too-long";
  if (!/^[a-z0-9-]+$/.test(name)) return "characters";
  if (name.startsWith("-") || name.endsWith("-")) return "hyphen";
  if (RESERVED_USERNAMES.includes(name)) return "reserved";
  return null;
}
