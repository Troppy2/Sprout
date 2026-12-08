/**
 * ref_N <-> backendDOMNodeId, per tab. Refs die on navigation (rules-gotchas).
 *
 * The map lives in memory (decided 2026-12-07). The counter is NOT reset on navigation:
 * if it were, an old ref_3 would silently point at the new page's third node.
 * A monotonic counter per tab makes every stale ref fail loudly instead.
 *
 * The map lives in memory, so a worker restart forgets it. Each worker run
 * starts its counter at a random block: a ref minted before the
 * restart fails instead of naming a different node after it.
 */

/** First ref number of this worker run: a random multiple of 1000 in 1000..999000. */
const RUN_BASE = (1 + Math.floor(Math.random() * 999)) * 1000;

export class RefNotFoundError extends Error {
  readonly code = "ref_not_found";
  constructor(ref: string) {
    super(`${ref} is not a current ref for this tab (the page may have changed). Call read_page or find again.`);
  }
}

interface TabRefs {
  next: number;
  byRef: Map<string, number>;
  byNode: Map<number, string>;
}

const tabs = new Map<number, TabRefs>();

function forTab(tabId: number): TabRefs {
  let t = tabs.get(tabId);
  if (!t) {
    t = { next: RUN_BASE, byRef: new Map(), byNode: new Map() };
    tabs.set(tabId, t);
  }
  return t;
}

/** The existing ref for this node, or a new ref_<n>. */
export function refFor(tabId: number, backendDOMNodeId: number): string {
  const t = forTab(tabId);
  const existing = t.byNode.get(backendDOMNodeId);
  if (existing) return existing;
  const ref = `ref_${t.next++}`;
  t.byRef.set(ref, backendDOMNodeId);
  t.byNode.set(backendDOMNodeId, ref);
  return ref;
}

/** The node id, or RefNotFoundError. Never guesses a nearby ref. */
export function resolveRef(tabId: number, ref: string): number {
  const id = tabs.get(tabId)?.byRef.get(ref);
  if (id === undefined) throw new RefNotFoundError(ref);
  return id;
}

/** Drop every ref for the tab. The counter keeps going (see header). */
export function clearRefs(tabId: number): void {
  const t = tabs.get(tabId);
  if (!t) return;
  t.byRef.clear();
  t.byNode.clear();
}

/** Listeners other per-page caches can join (pagemap.ts), so one rule decides "new page". */
const onPageChanged = new Set<(tabId: number) => void>();
export function onNewPage(listener: (tabId: number) => void): void {
  onPageChanged.add(listener);
}
function pageChanged(tabId: number): void {
  clearRefs(tabId);
  for (const l of onPageChanged) l(tabId);
}

// Top level, so a sleeping worker wakes for them.
chrome.debugger.onEvent.addListener((source, method, params) => {
  if (method !== "Page.frameNavigated" || typeof source.tabId !== "number") return;
  const frame = (params as { frame?: { parentId?: string } } | undefined)?.frame;
  if (frame && !frame.parentId) pageChanged(source.tabId);
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  // The debugger may be detached during a navigation; the URL change still fires.
  if (changeInfo.url !== undefined) pageChanged(tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  pageChanged(tabId);
  tabs.delete(tabId);
});
