import { DEFAULT_CONTEXT, listAgentTabs, type TabInfo, type ToolContext } from "../lib/group";
import { neutralize } from "../security/untrusted";

/** Lists only tabs inside the Sprout group (INV-2). Titles are page data: neutralized. */
export async function tabsContext(_args?: unknown, ctx: ToolContext = DEFAULT_CONTEXT): Promise<TabInfo[]> {
  const tabs = await listAgentTabs(ctx.agentKey);
  return tabs.map((tab) => ({ ...tab, title: neutralize(tab.title) }));
}
