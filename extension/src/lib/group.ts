/**
 * Each agent's tab group is its whole world (INV-2, SEC-030, #7).
 *
 * `chrome.tabGroups` has no create method: a group is born when tabs are
 * grouped and dies with its last tab. So a group is discovered lazily, always
 * from a real tab, and a stored id is only a hint that may be stale.
 *
 * Agents are keyed "<client>#<n>" by the transport. The empty key is the
 * single-agent "Sprout" group (tools called with no agent context).
 */

export interface ToolContext {
  agentKey: string;
}

export const DEFAULT_AGENT_KEY = "";
export const DEFAULT_CONTEXT: ToolContext = { agentKey: DEFAULT_AGENT_KEY };

const BASE_TITLE = "Sprout";
const MAX_TITLE = 24;
/** Every agent's group is green: green is the user's "an agent is here" signal (decision 2026-12-05). */
const GROUP_COLOR = "green";
const STORAGE_KEY = "agentGroups";

/** "opencode#1" -> "Sprout: opencode", "opencode#2" -> "Sprout: opencode 2", "" -> "Sprout". */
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

/** The agent's group id, but only if that group still exists. */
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

  // chrome.storage.session is cleared on extension reload, but the group
  // survives. Find it again by title before making a new one.
  const found = await findGroupByTitle(groupTitle(agentKey));
  if (found !== undefined) await rememberGroup(agentKey, found);
  return found;
}

async function findGroupByTitle(title: string): Promise<number | undefined> {
  try {
    const groups = await chrome.tabGroups.query({ title });
    // A same-named group in another colour is not ours (SEC-030).
    return groups.find((group) => group.color === GROUP_COLOR)?.id;
  } catch {
    return undefined;
  }
}

/** Group changes run one at a time: parallel creates each made a group (BB-032). */
let groupQueue: Promise<unknown> = Promise.resolve();

/** Adds a tab to the agent's group, creating and titling it if needed. Returns the group id. */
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

/** The title of a Sprout group that owns `groupId`, if it is one. */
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
 * Resolves a model-supplied tab id against the live tab and the agent's group.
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
}

function toTabInfos(tabs: chrome.tabs.Tab[]): TabInfo[] {
  return tabs
    .filter((tab) => typeof tab.id === "number")
    .map((tab) => ({ tabId: tab.id as number, url: tab.url ?? "", title: tab.title ?? "" }));
}

/** Tabs this agent may touch: its own group only. */
export async function listAgentTabs(agentKey: string = DEFAULT_AGENT_KEY): Promise<TabInfo[]> {
  const groupId = await getAgentGroupId(agentKey);
  if (groupId === undefined) return [];

  return toTabInfos(await chrome.tabs.query({ groupId }));
}

/** Tabs in every agent's group, for checks that cover all agents (downloads). */
export async function listAllSproutTabs(): Promise<TabInfo[]> {
  const groups = await chrome.tabGroups.query({});
  const ours: number[] = [];
  for (const group of groups) {
    if (await sproutOwner(group.id)) ours.push(group.id);
  }
  const lists = await Promise.all(ours.map((groupId) => chrome.tabs.query({ groupId })));
  return toTabInfos(lists.flat());
}
