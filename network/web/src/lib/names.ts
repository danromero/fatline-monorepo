import { MAX_USERNAME, usernameKey, usernameProblem } from "../../../src/protocol/usernames.ts";
import type { UsernameProblem } from "../../../src/protocol/usernames.ts";
import type { Api } from "./api.ts";

/**
 * The join screen's username box (docs/NETWORK.md, A network's own usernames): what the rule says at
 * once, and what the network says about the rest, in a line under the box. Kept apart from the rest of
 * joining (account.ts), which loads only when someone joins or signs in with a passkey.
 */

/** What the username box says about what's typed. `unknown` when the network couldn't be asked. */
export type NameCheck =
  | { state: "empty" }
  | { state: "checking"; name: string }
  | { state: "free"; name: string }
  | { state: "problem"; name: string; problem: UsernameProblem }
  | { state: "unknown"; name: string };

const RULE = `Letters, numbers and hyphens, up to ${MAX_USERNAME}.`;

/** The line under the username box. */
export function nameLine(check: NameCheck): string {
  if (check.state === "empty") return RULE;
  if (check.state === "checking") return `Checking @${check.name}…`;
  if (check.state === "free") return `@${check.name} is free. ${RULE}`;
  if (check.state === "unknown") return RULE;
  switch (check.problem) {
    case "taken": return `@${check.name} is taken.`;
    case "reserved": return `@${check.name} isn't available.`;
    case "too-long": return `That's over ${MAX_USERNAME} characters.`;
    case "hyphen": return "Start and end with a letter or a number.";
    case "characters": return RULE;
    default: return RULE;
  }
}

/** What can be said about `typed` without asking: an empty box, or a name the rule refuses. Null when the network has to say. */
export function nameAtOnce(typed: string): NameCheck | null {
  const name = usernameKey(typed);
  const problem = usernameProblem(name);
  if (problem === "empty") return { state: "empty" };
  return problem ? { state: "problem", name, problem } : null;
}

/** Asks the network whether `typed` is free, with the ticket the invite's answer carried. */
export async function checkName(api: Api, typed: string, ticket: string): Promise<NameCheck> {
  const now = nameAtOnce(typed);
  if (now) return now;
  const name = usernameKey(typed);
  try {
    const { data } = await api.request<{ name: string; free: boolean; problem?: UsernameProblem }>("GET", `/usernames/${encodeURIComponent(name)}?ticket=${encodeURIComponent(ticket)}`);
    return data.free ? { state: "free", name: data.name } : { state: "problem", name: data.name, problem: data.problem ?? "taken" };
  } catch {
    return { state: "unknown", name };
  }
}


/** What a browser a phone signed in by scanning is told about passkeys, which it can't make or remove (403). */
export const SCAN_ONLY_LINE = "Sign in here with a passkey to manage them.";
