/**
 * The Sprout tab group is the agent's whole world (INV-2, SEC-030).
 *
 * `chrome.tabGroups` has no create method: a group is born when tabs are
 * grouped and dies with its last tab. So a group is discovered lazily, always
 * from a real tab, and the stored id is treated as a hint that may be stale.
 */
import { replacementFor } from "./replaced";

export interface ToolContext {
  agentKey: string;
  /** When this call must stop waiting for the user (ms since epoch). One budget for every prompt in the call. */
  deadline?: number;
  /** Aborted by Stop (inflight.ts). Long waits check it every tick. */
  signal?: AbortSignal;
}

export const DEFAULT_AGENT_KEY = "";
export const DEFAULT_CONTEXT: ToolContext = { agentKey: DEFAULT_AGENT_KEY };

const BASE_TITLE = "Sprout";
const MAX_TITLE = 24;
const GROUP_COLOR = "green";
const STORAGE_KEY = "agentGroups";

export function groupTitle(agentKey: string): string {
  if (agentKey === DEFAULT_AGENT_KEY) return BASE_TITLE;

  const hash = agentKey.lastIndexOf("#");
  const client = hash === -1 ? agentKey : agentKey.slice(0, hash);
  const slot = hash === -1 ? 1 : Number(agentKey.slice(hash + 1)) || 1;
  const suffix = slot > 1 ? ` ${slot}` : "";
  return `${BASE_TITLE}: ${client}`.slice(0, MAX_TITLE - suffix.length).trimEnd() + suffix;
}

async function storedGroups(): Promise<Record<string, number>> {
  const stored = await chrome.storage.session.get(STORAGE_KEY);
  const map = stored[STORAGE_KEY];
  return typeof map === "object" && map !== null ? (map as Record<string, number>) : {};
}

async function rememberGroup(agentKey: string, groupId: number | undefined): Promise<void> {
  const map = await storedGroups();
  if (groupId === undefined) delete map[agentKey];
  else map[agentKey] = groupId;
  await chrome.storage.session.set({ [STORAGE_KEY]: map });
}

/** The saved group id, but only if that group still exists. */
export async function getAgentGroupId(agentKey: string = DEFAULT_AGENT_KEY): Promise<number | undefined> {
  const id = (await storedGroups())[agentKey];

  if (typeof id === "number") {
    try {
      await chrome.tabGroups.get(id);
      return id;
    } catch {
      await rememberGroup(agentKey, undefined);
    }
  }

  // chrome.storage.session is cleared on extension reload and browser restart,
  // but the group itself survives. Find it again by title before making a new one.
  const found = await findGroupByTitle(groupTitle(agentKey));
  if (found !== undefined) await rememberGroup(agentKey, found);
  return found;
}

async function findGroupByTitle(title: string): Promise<number | undefined> {
  try {
    // Via tabs, not chrome.tabGroups.query: that throws "No current window"
    // when no window is focused, and a miss here would create a second group.
    // A group always holds at least one tab, so none is missed.
    const seen = new Set<number>();
    for (const tab of await chrome.tabs.query({})) {
      if (tab.groupId < 0 || seen.has(tab.groupId)) continue;
      seen.add(tab.groupId);
      const group = await chrome.tabGroups.get(tab.groupId).catch(() => undefined);
      // The green colour is the user's trust signal; a same-named other-coloured
      // group is not ours (SEC-030).
      if (group && group.title === title && group.color === GROUP_COLOR) return group.id;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Group changes run one at a time. MCP clients make parallel calls, and two
 * creates that both saw "no group" each made one (BB-032).
 */
let groupQueue: Promise<unknown> = Promise.resolve();

/**
 * Adds a tab to the saved Sprout group, or creates the group and titles it.
 * Returns the group id. Never creates an empty group, Chrome would reject it.
 */
export function addTabToAgentGroup(tabId: number, agentKey: string = DEFAULT_AGENT_KEY): Promise<number> {
  const run = groupQueue.then(() => groupTab(tabId, agentKey));
  groupQueue = run.catch(() => {});
  return run;
}

async function groupTab(tabId: number, agentKey: string): Promise<number> {
  const existing = await getAgentGroupId(agentKey);

  if (existing !== undefined) {
    try {
      return await chrome.tabs.group({ tabIds: [tabId], groupId: existing });
    } catch {
      // The group disappeared between the check and the grouping call.
      await rememberGroup(agentKey, undefined);
    }
  }

  const groupId = await chrome.tabs.group({ tabIds: [tabId] });
  await chrome.tabGroups.update(groupId, { title: groupTitle(agentKey), color: GROUP_COLOR });
  await rememberGroup(agentKey, groupId);
  return groupId;
}

async function sproutOwner(groupId: number): Promise<string | undefined> {
  if (groupId < 0) return undefined;
  try {
    const group = await chrome.tabGroups.get(groupId);
    const title = group.title ?? "";
    return group.color === GROUP_COLOR && (title === BASE_TITLE || title.startsWith(`${BASE_TITLE}:`)) ? title : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves a model-supplied tab id against the live tab and the stored group.
 * A number from the model is never trusted on its own (SEC-030).
 */
export async function requireSproutTab(tabId: number, agentKey: string = DEFAULT_AGENT_KEY): Promise<chrome.tabs.Tab> {
  if (!Number.isInteger(tabId) || tabId < 0) {
    throw new Error(`Invalid tabId "${String(tabId)}". Call tabs_context for current tabs.`);
  }

  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    const now = await replacementFor(tabId);
    if (now !== undefined) {
      throw new Error(`Tab ${tabId} was replaced by tab ${now} (Chrome swapped it, for example when waking a tab it had put to sleep). Use tabId ${now}.`);
    }
    throw new Error(`No tab with id ${tabId}. Call tabs_context for current tabs.`);
  }

  const groupId = await getAgentGroupId(agentKey);
  if (groupId !== undefined && tab.groupId === groupId) return tab;

  const owner = await sproutOwner(tab.groupId ?? -1);
  if (owner) {
    throw new Error(`Refused: tab ${tabId} belongs to another agent ("${owner}"). Open your own tab with tabs_create.`);
  }
  throw new Error(
    `Refused: tab ${tabId} is not in the Sprout group. Open a tab with tabs_create, or ask the user to hand that tab over.`,
  );
}

export interface TabInfo {
  tabId: number;
  url: string;
  title: string;
  /** Chrome discarded it to save memory (BB-079): navigate wakes it. */
  asleep?: boolean;
}

function toTabInfos(tabs: chrome.tabs.Tab[]): TabInfo[] {
  return tabs
    .filter((tab) => typeof tab.id === "number")
    .map((tab) => ({ tabId: tab.id as number, url: tab.url ?? "", title: tab.title ?? "", ...(tab.discarded ? { asleep: true } : {}) }));
}

/** Tabs the agent may touch, in the saved group only. */
export async function listAgentTabs(agentKey: string = DEFAULT_AGENT_KEY): Promise<TabInfo[]> {
  const groupId = await getAgentGroupId(agentKey);
  if (groupId === undefined) return [];

  return toTabInfos(await chrome.tabs.query({ groupId }));
}

export async function listAllSproutTabs(): Promise<TabInfo[]> {
  // Start from tabs, not chrome.tabGroups.query({}): that call resolves a
  // "current window" and throws "No current window" when none is focused
  // (seen from the downloads hold). tabs.query({}) needs no current window.
  const all = await chrome.tabs.query({});
  const owner = new Map<number, boolean>();
  for (const tab of all) {
    if (tab.groupId < 0 || owner.has(tab.groupId)) continue;
    owner.set(tab.groupId, (await sproutOwner(tab.groupId)) !== undefined);
  }
  return toTabInfos(all.filter((tab) => owner.get(tab.groupId) === true));
}
