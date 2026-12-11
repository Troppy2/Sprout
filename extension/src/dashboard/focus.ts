import { listAgentTabs } from "../lib/group";

/** Go to tabs (5.5 D1): bring the agent's first tab and its window to the front. No new permission. */
export async function focusAgent(agentKey: string): Promise<boolean> {
  const [first] = await listAgentTabs(agentKey);
  if (!first) return false;
  const tab = await chrome.tabs.get(first.tabId);
  await chrome.tabs.update(first.tabId, { active: true });
  if (typeof tab.windowId === "number") await chrome.windows.update(tab.windowId, { focused: true });
  return true;
}
