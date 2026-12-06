import { DEFAULT_CONTEXT, listAgentTabs, type TabInfo, type ToolContext } from "../lib/group";

/** Lists only tabs inside the caller's own group (INV-2, #7). */
export async function tabsContext(_args?: unknown, ctx: ToolContext = DEFAULT_CONTEXT): Promise<TabInfo[]> {
  return listAgentTabs(ctx.agentKey);
}
