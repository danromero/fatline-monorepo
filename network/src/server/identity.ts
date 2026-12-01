/**
 * The FID that likes a post saved as feedback and posts the admin's replies to it (feedback.ts). No
 * member number is 0, so no member can be it.
 */
export const FEEDBACK_FID = 0;
/** How FEEDBACK_FID is named wherever names show. */
export const FEEDBACK_NAME = "feedback";

/**
 * How someone shows: their username, `feedback` for FEEDBACK_FID, or !fid without either. Only a member
 * who came with Farcaster before the network left it can have no username.
 */
export const displayUsername = (fid: number, name: string | null) => name ?? (fid === FEEDBACK_FID ? FEEDBACK_NAME : `!${fid}`);
