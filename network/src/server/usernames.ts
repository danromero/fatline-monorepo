import { usernameKey, usernameProblem } from "../protocol/usernames.ts";
import type { UsernameProblem } from "../protocol/usernames.ts";
import type { Context } from "./env.ts";
import { base64url, decodePart, fromBase64url, HttpError, json } from "./http.ts";
import { sameBytes, seal } from "./seal.ts";

/** `GET /usernames/{name}`: the name as it would be kept, and whether it's free or why it isn't. */
export interface UsernameCheck {
  name: string;
  free: boolean;
  problem?: UsernameProblem;
}

const TICKET_LIFE = 30 * 60;

/**
 * What `GET /invites/{code}` hands someone whose invite can open an account, so they can ask about
 * names for the next half hour: when it ends, and the network's MAC over that. It isn't the invite: an
 * app asks about a name with every letter typed, and those shouldn't each be a guess at a code.
 */
export async function nameTicket(context: Context): Promise<string> {
  const body = new Uint8Array(4);
  new DataView(body.buffer).setUint32(0, context.now + TICKET_LIFE);
  const ticket = new Uint8Array(20);
  ticket.set(body);
  ticket.set(await seal(context, "name ticket", body), 4);
  return base64url(ticket);
}

async function ticketIsGood(context: Context, text: string | null): Promise<boolean> {
  const ticket = text === null ? null : fromBase64url(text);
  if (ticket?.length !== 20) return false;
  const body = ticket.subarray(0, 4);
  if (new DataView(body.buffer, body.byteOffset, 4).getUint32(0) < context.now) return false;
  return sameBytes(ticket.subarray(4), await seal(context, "name ticket", body));
}

/**
 * GET /usernames/{name}?ticket=: whether someone joining could take the name, for the app to say so
 * while they type. Only someone who opened a good invite in the last half hour may ask (`nameTicket`):
 * who is in a network is its members' to know, and a name that's taken says someone is. A name is taken
 * whatever its case, by any member.
 */
export async function usernameCheck(context: Context, request: Request, escaped: string) {
  if (!(await ticketIsGood(context, new URL(request.url).searchParams.get("ticket")))) {
    throw new HttpError(401, "Open an invite to this network first.");
  }

  const typed = decodePart(escaped);
  const name = usernameKey(typed ?? "");
  const problem = typed === null ? "characters" : usernameProblem(name);
  if (problem) return json({ name, free: false, problem } satisfies UsernameCheck);
  const taken = await context.db.prepare("SELECT 1 FROM members WHERE username = ?1 COLLATE NOCASE LIMIT 1").bind(name).first();
  return json((taken ? { name, free: false, problem: "taken" } : { name, free: true }) satisfies UsernameCheck);
}
