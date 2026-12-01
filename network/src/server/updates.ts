import type { FatlineUpdate } from "../protocol/api.ts";
import type { Context } from "./env.ts";
import { sha256Hex } from "./http.ts";
import { notModified } from "./posts.ts";

/**
 * What's new in the Fatline apps, for this network's web app, whose content policy lets it reach only its
 * own network: fatline.tech/updates.json (posted on admin.fatline.tech), passed on. UPDATES_URL names
 * another list, or "off". Each isolate keeps the list 60 seconds, and fatline.tech keeps it a minute,
 * so a post shows within about two minutes. A list that can't be read gives none: Activity has no row.
 */

const DEFAULT_URL = "https://fatline.tech/updates.json";
const FRESH_SECONDS = 60;
const MOST = 100;
const TIMEOUT_MS = 3000;
const PLATFORMS = new Set(["iphone", "web"]);

interface KeptUpdates {
  at: number;
  updates: FatlineUpdate[];
  body: string;
  tag: string;
}

/** The list as this isolate last read it, by where from, so tests on one Worker with different lists don't share it. */
const kept = new Map<string, KeptUpdates>();
let emptyEntry: Promise<KeptUpdates> | undefined;

async function pack(updates: FatlineUpdate[], at: number): Promise<KeptUpdates> {
  const body = JSON.stringify({ updates });
  const tag = `"${(await sha256Hex(body)).slice(0, 32)}"`;
  return { at, updates, body, tag };
}

const emptyUpdates = () => (emptyEntry ??= pack([], 0));

const text = (value: unknown, most: number) => (typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, most) : "");
const whole = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null);

/** Only what the web app draws, held to its shape: another site's list is read, not trusted. */
export function cleanUpdates(body: unknown): FatlineUpdate[] {
  const list = typeof body === "object" && body !== null && Array.isArray((body as { updates?: unknown }).updates) ? (body as { updates: unknown[] }).updates : [];
  const updates: FatlineUpdate[] = [];
  for (const entry of list.slice(0, MOST)) {
    if (typeof entry !== "object" || entry === null) continue;
    const raw = entry as Record<string, unknown>;
    const id = whole(raw.id);
    const posted = whole(raw.posted);
    const platforms = Array.isArray(raw.platforms) ? [...new Set(raw.platforms.filter((platform): platform is "iphone" | "web" => typeof platform === "string" && PLATFORMS.has(platform)))] : [];
    const headline = text(raw.headline, 100);
    if (id === null || posted === null || platforms.length === 0 || !headline) continue;
    updates.push({ id, platforms: platforms.sort(), build: whole(raw.build), headline, line: text(raw.line, 200), posted });
  }
  return updates.sort((a, b) => b.posted - a.posted || b.id - a.id);
}

async function read(url: string, now: number): Promise<KeptUpdates> {
  const copy = kept.get(url);
  if (copy && now - copy.at < FRESH_SECONDS) return copy;
  try {
    const response = await fetch(url, { headers: { accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`answered ${response.status}`);
    const entry = await pack(cleanUpdates(await response.json()), now);
    kept.set(url, entry);
    return entry;
  } catch (error) {
    console.warn("updates_unread", error instanceof Error ? error.message : String(error));
    // The last list this isolate read, if any, rather than none at all.
    return copy ?? emptyUpdates();
  }
}

export async function updates(context: Context, request?: Request): Promise<Response> {
  const setting = context.env.UPDATES_URL?.trim();
  const entry = setting === "off" ? await emptyUpdates() : await read(setting || DEFAULT_URL, context.now);
  if (request?.headers.get("if-none-match") === entry.tag) return notModified(entry.tag);
  return new Response(entry.body, {
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", etag: entry.tag },
  });
}
