import type { Account, AccountRequest, JoinRequest, JoinStatus, Passkey, PasskeyMakeOptions, PasskeyUseOptions } from "../../../src/protocol/api.ts";
import { accountText, deviceText, networkKeyText, unixTime } from "../../../src/protocol/approvals.ts";
import { toHex } from "../../../src/protocol/protobuf.ts";
import { usernameKey } from "../../../src/protocol/usernames.ts";
import type { Api } from "./api.ts";
import { newKey, signText } from "./keys.ts";
import type { Key } from "./keys.ts";
import { ask, creationOptions, madeAnswer, requestOptions, usedAnswer } from "./passkey.ts";
import type { Credentials } from "./passkey.ts";
import type { Identity } from "./signin.ts";

/**
 * Getting in with no phone (docs/NETWORK.md, Accounts and Passkeys): an invite opens an account for a
 * device key this browser makes, or a passkey or the admin's welcome-back link lets a new device key in. Either way the browser then
 * holds two keys of its own, a device key for this network alone and a network key it approved, and
 * joins and signs in as an app does.
 */

/**
 * Opens an account with an invite, for a device key made before asking (entry.ts keeps it), which
 * signs for the username. The same key asking again, after an answer was lost, gets the same account.
 */
export async function openAccount(api: Api, host: string, invite: string, typed: string, device: Key, now?: Date): Promise<Account> {
  const username = usernameKey(typed);
  const issued = unixTime(now);
  const request: AccountRequest = { invite, username, deviceKey: toHex(device.publicKey), issued, signature: await signText(device, accountText(host, username, device.publicKey, issued)) };
  return (await api.request<Account>("POST", "/accounts", request)).data;
}

/**
 * Joins with a device the network already trusts: a network key (a new one unless `network` is given,
 * as when a join's answer was lost), approved by the device key, sent with no custody approval, and
 * `name`, what this browser calls itself, for its member's list of keys. The identity holds both keys,
 * ready to sign in.
 */
export async function joinWithDevice(api: Api, host: string, fid: number, device: Key, options: { network?: Key; name?: string; now?: Date } = {}): Promise<{ identity: Identity; status: JoinStatus }> {
  const network = options.network ?? (await newKey());
  const issued = unixTime(options.now);
  const request: JoinRequest = {
    fid, deviceKey: toHex(device.publicKey), networkKey: toHex(network.publicKey),
    networkApproval: { issued, signature: await signText(device, networkKeyText(host, fid, network.publicKey, issued)) },
    ...(options.name ? { name: options.name.slice(0, 64) } : {}),
  };
  const { data } = await api.request<{ status: JoinStatus }>("POST", "/join", request);
  return { identity: { fid, host, network, device }, status: data.status };
}

/**
 * Opens a welcome-back link (docs/NETWORK.md, Welcome-back links) for a device key made before asking
 * (entry.ts keeps it), which signs the code. The network lets that key in as the link's member, and says
 * who that is. The same key asking again, after an answer was lost, gets the same answer.
 */
export async function openWelcomeBack(api: Api, host: string, code: string, device: Key): Promise<Account> {
  const deviceSignature = await signText(device, deviceText(host, device.publicKey, code));
  return (await api.request<Account>("POST", "/welcome-back", { code, deviceKey: toHex(device.publicKey), deviceSignature })).data;
}

/** A device key and the passkey challenge made for it, asked ahead so a click goes straight to the browser's prompt. */
export interface SignInStart {
  device: Key;
  options: PasskeyUseOptions;
  /** When it was asked, in ms: a challenge lasts 5 minutes. */
  asked: number;
}

/** `device`, one kept from a sign-in whose answer was lost, asks again with the same key, so no second device is let in. */
export async function startPasskeySignIn(api: Api, device?: Key): Promise<SignInStart> {
  device ??= await newKey();
  const { data } = await api.request<PasskeyUseOptions>("POST", "/passkeys/signin/options", { deviceKey: toHex(device.publicKey) });
  return { device, options: data, asked: Date.now() };
}

/** Whether a start is still good to use: asked within 4 of the challenge's 5 minutes. */
export const fresh = (start: SignInStart | null | undefined, now = Date.now()): start is SignInStart => !!start && now - start.asked < 4 * 60_000;

/** Signs in with a passkey: the browser's prompt, then the network lets the start's device key in as the passkey's member. */
export async function passkeySignIn(api: Api, credentials: Credentials | null, host: string, start: SignInStart): Promise<{ account: Account; device: Key }> {
  const answer = usedAnswer(await ask(credentials, (each) => each.get(requestOptions(start.options))));
  const deviceSignature = await signText(start.device, deviceText(host, start.device.publicKey, start.options.challenge));
  const { data } = await api.request<Account>("POST", "/passkeys/signin", { ...answer, deviceKey: toHex(start.device.publicKey), deviceSignature });
  return { account: data, device: start.device };
}

/** The options for making a passkey, asked ahead so the click goes straight to the prompt. */
export const passkeyOptions = async (api: Api) => (await api.request<PasskeyMakeOptions>("POST", "/passkeys/options")).data;

/** Makes a passkey for the signed-in member, named for this browser, with options asked just now or ahead. */
export async function makePasskey(api: Api, credentials: Credentials | null, label: string, options?: PasskeyMakeOptions): Promise<Pick<Passkey, "id" | "added" | "label">> {
  const asked = options ?? (await passkeyOptions(api));
  const answer = madeAnswer(await ask(credentials, (each) => each.create(creationOptions(asked))));
  return (await api.request<Pick<Passkey, "id" | "added" | "label">>("POST", "/passkeys", { ...answer, label })).data;
}

