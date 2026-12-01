import type { MyKey, Passkey } from "../../../src/protocol/api.ts";

/** What Settings asks before this browser throws away a way into its member's account. */

/**
 * Whether this browser is the only way into its member's account: it holds a device key, the network
 * keeps accounts, and the member has no passkey (or it isn't known yet). Signing it out, then, leaves
 * only the admin to let them back in.
 */
export const onlyWayIn = (accounts: boolean, hasDevice: boolean, passkeys: Passkey[] | null) => accounts && hasDevice && (passkeys === null || passkeys.length === 0);

/**
 * The keys Settings › Browsers lists: each browser a phone signed in (`label`), each browser that joined
 * with a key of its own (`name`), and this one, whatever it is. An app's own key is left out.
 */
export const browserKeys = (keys: MyKey[], own: string) => keys.filter((key) => key.label !== null || !!key.name || key.key === own);

/** What a listed browser is called. */
export const browserTitle = (key: MyKey) => key.label ?? key.name ?? "This browser";
