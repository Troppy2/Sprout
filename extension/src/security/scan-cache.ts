/**
 * Scan verdict cache, split by verdict (decided 2026-11-15):
 *  - "no-signs": chrome.storage.session only, gone when the browser closes.
 *    A stale clean verdict is the fail-open case, so it lives the shortest.
 *  - "suspicious" / "dangerous": chrome.storage.local, until the user clears it
 *    on the dashboard or RUBRIC_VERSION changes. A stale warning costs one prompt.
 * Key: `${rubricVersion}|${origin}${pathname}|${pageHash}`. A new hash is a
 * miss, which forces a rescan.
 *
 *
 * Read first: https://developer.chrome.com/docs/extensions/reference/api/storage
 */
import { RUBRIC_VERSION, type ScanResult } from "./scan";

export const SESSION_KEY = "scanClean";
export const LOCAL_KEY = "scanFlagged";
/** Keeps both stores bounded: drop the oldest entries past this. */
export const MAX_ENTRIES = 500;

/** The key above. Query and fragment are stripped. */
export function cacheKey(rubricVersion: number, url: string, pageHash: string): string {
  let base = url;
  try {
    const u = new URL(url);
    base = `${u.origin}${u.pathname}`;
  } catch {
    base = url.split(/[?#]/)[0];
  }
  return `${rubricVersion}|${base}|${pageHash}`;
}

interface Entry {
  result: ScanResult;
  at: number;
}
type Store = Record<string, Entry>;

const VERDICTS = new Set(["no-signs", "suspicious", "dangerous"]);

function valid(entry: unknown): entry is Entry {
  if (!entry || typeof entry !== "object") return false;
  const r = (entry as Entry).result;
  return (
    !!r &&
    typeof r === "object" &&
    VERDICTS.has(r.verdict) &&
    typeof r.score === "number" &&
    Array.isArray(r.signals) &&
    r.rubricVersion === RUBRIC_VERSION
  );
}

async function readStore(area: chrome.storage.StorageArea, key: string): Promise<Store> {
  const raw = (await area.get(key))[key];
  return raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Store) } : {};
}

/** Local first (a flag wins), then session. Malformed or old-rubric entries are a miss. */
export async function getCached(key: string): Promise<ScanResult | null> {
  for (const [area, name] of [
    [chrome.storage.local, LOCAL_KEY],
    [chrome.storage.session, SESSION_KEY],
  ] as const) {
    const entry = (await readStore(area, name))[key];
    if (valid(entry)) return entry.result;
  }
  return null;
}

/** Session or local by verdict; each store trimmed to MAX_ENTRIES, oldest first. */
export async function putCached(key: string, result: ScanResult): Promise<void> {
  const flagged = result.verdict !== "no-signs";
  const [area, name] = flagged ? [chrome.storage.local, LOCAL_KEY] : [chrome.storage.session, SESSION_KEY];
  const store = await readStore(area, name);
  // Old-rubric entries are never read again; drop them and whatever they held.
  for (const [k, entry] of Object.entries(store)) if (!valid(entry)) delete store[k];
  delete store[key];
  // Rules and node ids only: the matched snippets are page text (BB-082).
  store[key] = { result: { ...result, signals: result.signals.map((s) => ({ ...s, excerpt: "" })) }, at: Date.now() };
  const keys = Object.keys(store);
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete store[old];
  await area.set({ [name]: store });
}

/** The dashboard's "Clear warning". Extension pages only, never a tool. */
export async function clearFlag(key: string): Promise<void> {
  const store = await readStore(chrome.storage.local, LOCAL_KEY);
  delete store[key];
  await chrome.storage.local.set({ [LOCAL_KEY]: store });
}

export interface FlaggedPage {
  key: string;
  /** origin + path, from the key. */
  page: string;
  verdict: ScanResult["verdict"];
  at: number;
  signals: ScanResult["signals"];
}

/** Flagged pages for the dashboard, newest first. */
export async function listFlagged(): Promise<FlaggedPage[]> {
  const store = await readStore(chrome.storage.local, LOCAL_KEY);
  return Object.entries(store)
    .filter(([, e]) => valid(e))
    .map(([key, e]) => ({ key, page: key.split("|")[1] ?? key, verdict: e.result.verdict, at: e.at, signals: e.result.signals }))
    .sort((a, b) => b.at - a.at);
}

/** The user's answer to a dangerous-page prompt, per page version. Session only. */
export const DECISIONS_KEY = "scanDecisions";
export type ScanDecision = "continue" | "leave";

export async function getScanDecision(key: string): Promise<ScanDecision | null> {
  const raw = (await chrome.storage.session.get(DECISIONS_KEY))[DECISIONS_KEY];
  if (!raw || typeof raw !== "object" || !Object.hasOwn(raw, key)) return null;
  const v = (raw as Record<string, unknown>)[key];
  return v === "continue" || v === "leave" ? v : null;
}

/** The approve window only (an extension page). Never reachable from a tool. */
export async function setScanDecision(key: string, decision: ScanDecision): Promise<void> {
  const raw = (await chrome.storage.session.get(DECISIONS_KEY))[DECISIONS_KEY];
  const map = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, ScanDecision>) } : {};
  map[key] = decision;
  const keys = Object.keys(map);
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete map[old];
  await chrome.storage.session.set({ [DECISIONS_KEY]: map });
}
