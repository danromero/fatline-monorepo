import type { FatlineUpdate } from "../../../src/protocol/api.ts";
import { shortDay } from "./time.ts";

/**
 * What's new in the Fatline apps, as Activity's row and What's New say it, the same words as the iPhone's
 * (design/release-notes-plan.md, option A; one line in Activity and the whole note in What's New since
 * November 30, 2026). Every update shows on the web, the iPhone's too, with no platform named: the
 * console posts each for both now.
 */

/**
 * An @username in an update, as the iPhone finds it (apple/Shared/ReleaseNotes.swift): shown in bold.
 * Splitting on it keeps each name as an odd part.
 */
export const NAME = /((?<![\w@])@[a-z0-9][a-z0-9-]*(?:\.eth)?)/i;

/**
 * Activity's row, on one line: "What’s new: " and the headline, which the row sets in bold. Only the
 * headline; the line is What's New's.
 */
export const updateRow = (update: FatlineUpdate) => ({ lead: "What’s new: ", headline: update.headline });

/** What's New's small line: "Build 36 · Nov 28", or "Nov 25" for an update with no build. */
export const updateMeta = (update: FatlineUpdate) => [update.build === null ? "" : `Build ${update.build}`, shortDay(update.posted)].filter(Boolean).join(" · ");
