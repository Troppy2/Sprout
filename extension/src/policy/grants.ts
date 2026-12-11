/**
 * Per-origin grants: the core of MVP 1 (decision 2026-11-14, INV-9).
 *
 * Every origin starts with no grant. The user, never the model, raises it to
 * "look" (screenshot, read) or "act" (click, type, scroll, key). Grants live in
 * chrome.storage.local so they survive worker restarts and browser restarts.
 */

import { readAutoMode } from "../lib/settings";

/** "none" is never stored; a missing entry means none.*/
export type Tier = "none" | "look" | "act";

/** Stored shape: `chrome.storage.local.grants = { "https://example.com": "look" }`. */
export type GrantMap = Record<string, Exclude<Tier, "none">>;

export const GRANTS_KEY = "grants";

/** Higher number = more power. Use it to compare tiers, never compare strings. */
export const TIER_RANK: Record<Tier, number> = { none: 0, look: 1, act: 2 };

/**
 * The origin a grant is keyed by. `https://mail.google.com/x?y` -> `https://mail.google.com`.
 * about:blank has no origin and never needs a grant: return null for it and for
 * anything that does not parse.
 *
 * Only http: and https: produce a key.
 * Parked idea (user, 2026-12-07, design/decisions.md): accept only https by
 * default and ask before an http: page. A feature to workshop.
 */
export function originKey(url: string): string | null {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return null; // garbage never gets a key (fail closed, no throw into the gate)
  }
  if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") {
    return parsedUrl.origin;
  }
  return null;
}

/** Reads the map; malformed values are dropped (fail closed: treated as none). */
export async function readGrants(): Promise<GrantMap> {
  // we want to first read the map
  // we can create a const var to hold this, and then run checks on them
  const stored = (await chrome.storage.local.get(GRANTS_KEY))[GRANTS_KEY];
  // null-prototype map, so "constructor" or "__proto__" never resolve to a tier
  const grants: GrantMap = Object.create(null);
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return grants;
  for (const [origin, tier] of Object.entries(stored as Record<string, unknown>)) {
    // fail closed: only the two real tiers survive; "root", numbers, "none" are dropped
    if (tier === "look" || tier === "act") grants[origin] = tier;
  }
  return grants;
}

/** The tier for one origin, "none" if missing. */
export async function tierFor(origin: string): Promise<Tier> {
  // Auto mode: allowed everywhere, nothing stored, so turning it off asks again.
  if (await readAutoMode()) return "act";
  return (await readGrants())[origin] || "none";
}

/**
 * Only extension pages (approve window, popup) may call this. Never reachable
 * from a tool call or a bridge frame: the model cannot grant itself access.
 * "none" deletes the entry, anything else sets it.
 */
export async function setTier(origin: string, tier: Tier): Promise<void> {
  const grants = await readGrants();
  if (tier === "none") {
    delete grants[origin];
  } else {
    grants[origin] = tier;
  }
  await chrome.storage.local.set({ [GRANTS_KEY]: { ...grants } });
}
