import { DEFAULT_CONTEXT, listAgentTabs, type TabInfo, type ToolContext } from "../lib/group";
import { originKey } from "../policy/grants";
import { neutralize } from "../security/untrusted";
import { handlesFor } from "../vault/logins";

/**
 * Lists only tabs inside the Sprout group (INV-2). Titles are page data:
 * neutralized. Saved logins for a tab's origin are listed by handle only
 * (4.11), so the model knows fill_credential can sign in there.
 */
export async function tabsContext(_args?: unknown, ctx: ToolContext = DEFAULT_CONTEXT): Promise<Array<TabInfo & { logins?: string[] }>> {
  const tabs = await listAgentTabs(ctx.agentKey);
  return Promise.all(
    tabs.map(async (tab) => {
      const origin = originKey(tab.url);
      const logins = origin ? (await handlesFor(origin).catch(() => [])).map((l) => l.handle) : [];
      return { ...tab, title: neutralize(tab.title), ...(logins.length ? { logins } : {}) };
    }),
  );
}
