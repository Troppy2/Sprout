/**
 * tabs_context: the extension's tab list -> the text the model reads. Pure, so it
 * is unit-tested without starting the server. Never console.log here (stdout is MCP).
 */

export class InvalidResponseError extends Error {
  readonly code = "invalid_response";
}

export interface TabLine {
  tabId: number;
  url: string;
  title: string;
  logins: string[];
  /** Chrome discarded it to save memory (BB-079). */
  asleep: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function asTabList(value: unknown): TabLine[] {
  if (!Array.isArray(value)) {
    throw new InvalidResponseError("The extension did not return a tab list.");
  }
  return value.map((tab) => {
    if (!isRecord(tab)) {
      throw new InvalidResponseError("The extension returned a malformed tab entry.");
    }
    return {
      tabId: Number(tab.tabId),
      url: typeof tab.url === "string" ? tab.url : "",
      title: typeof tab.title === "string" ? tab.title : "",
      // Saved login handles for the tab's site (4.11). Handles only, never a secret.
      logins: Array.isArray(tab.logins) ? tab.logins.filter((h): h is string => typeof h === "string" && /^login_[a-z0-9_]+_\d+$/.test(h)) : [],
      asleep: tab.asleep === true,
    };
  });
}

export function formatTabs(tabs: TabLine[]): string {
  if (tabs.length === 0) return "No Sprout tabs are open. Use tabs_create to open one.";
  const lines = tabs.map(
    (tab) =>
      `- tabId ${tab.tabId}: ${tab.title || "(no title)"} - ${tab.url}` +
      (tab.asleep ? " (asleep: Chrome discarded it; navigate wakes it)" : "") +
      (tab.logins.length ? `\n  saved logins (use with fill_credential): ${tab.logins.join(", ")}` : ""),
  );
  return `Sprout tabs:\n${lines.join("\n")}`;
}
