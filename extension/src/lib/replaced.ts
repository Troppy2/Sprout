/**
 * Tabs Chrome swapped for a new id (BB-079): a discarded tab waking, a
 * prerendered page taking over. The old id stops working; an agent holding it
 * is told the new one instead of a bare "No tab with id". Kept in session
 * storage because the worker usually sleeps between tool calls. No chrome
 * listener here: pages (the dashboard) import lib/group.ts, which uses this.
 */
const KEY = "replacedTabs";
const MAX_ENTRIES = 50;
const MAX_HOPS = 5;

/** Recording still in flight, so a lookup right after a swap sees it. */
let recording: Promise<void> = Promise.resolve();

async function read(): Promise<Record<string, number>> {
  const stored = await chrome.storage.session.get(KEY);
  const value = stored[KEY];
  return typeof value === "object" && value !== null ? (value as Record<string, number>) : {};
}

export async function recordReplaced(addedTabId: number, removedTabId: number): Promise<void> {
  const map = await read();
  map[String(removedTabId)] = addedTabId;
  const keys = Object.keys(map);
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete map[key];
  await chrome.storage.session.set({ [KEY]: map });
}

/** The id that replaced this one (following a chain of swaps), if Chrome replaced it. */
export async function replacementFor(tabId: number): Promise<number | undefined> {
  await recording;
  const map = await read().catch(() => ({}) as Record<string, number>);
  let current: number | undefined;
  let next = map[String(tabId)];
  for (let hop = 0; hop < MAX_HOPS && typeof next === "number"; hop++) {
    current = next;
    next = map[String(next)];
  }
  return current;
}

/** Called by the worker's listener (lib/replaced-watch.ts). Lookups wait for it. */
export function noteReplaced(added: number, removed: number): void {
  recording = recording.then(() => recordReplaced(added, removed)).catch(() => {});
}
