import { isOwnPage } from "./lib/own-page";
import "./lib/downloads";
import "./lib/replaced-watch";
import "./policy/confirm";
import { runTracked } from "./inflight";
import { stopAll } from "./stop";
import { callDeadline, gate } from "./policy/gate";
import { getToolHandler } from "./tools/index";
import type { WorkerState } from "./background-state";
import { listAgentTabs } from "./lib/group";
import { hideOverlay, overlayLabel, overlayTabId, withOverlay } from "./overlay/overlay";
import { readAllowPrivateHosts, readAutoMode } from "./lib/settings";
import { lastTransportError, listAgents, startTransport, type AgentInfo, type TransportStatus } from "./transport";
import type { ToolFrame } from "../../server/src/protocol";

let status: TransportStatus = "disconnected";
const dashboards = new Set<chrome.runtime.Port>();

async function currentState(): Promise<WorkerState> {
  const agents = await Promise.all(
    listAgents().map(async (agent) => ({ ...agent, tabCount: (await listAgentTabs(agent.agentKey)).length })),
  );
  return {
    type: "state",
    status,
    agents,
    hostError: status === "connected" ? undefined : lastTransportError(),
    allowPrivateHosts: await readAllowPrivateHosts(),
  };
}

async function pushTo(port: chrome.runtime.Port): Promise<void> {
  const state = await currentState();
  try {
    port.postMessage(state);
  } catch {
    dashboards.delete(port);
  }
}

/** Agents seen last time, so the overlay can be taken off the tabs of one that left. */
let knownAgents = new Map<string, AgentInfo>();

function agentsChanged(agents: AgentInfo[]): void {
  const now = new Map(agents.map((a) => [a.agentKey, a]));
  for (const [key] of knownAgents) {
    if (!now.has(key)) {
      void listAgentTabs(key)
        .then((tabs) => Promise.all(tabs.map((t) => hideOverlay(t.tabId))))
        .catch(() => {});
    }
  }
  knownAgents = now;
  broadcast();
}

function broadcast(): void {
  for (const port of dashboards) void pushTo(port);
  void chrome.runtime.sendMessage({ type: "sprout-status", status, agents: listAgents() }).catch(() => {});
}

async function runTool(frame: ToolFrame, agent: AgentInfo | undefined): Promise<unknown> {
  if (!agent) throw new Error("Refused: unknown agent. Reconnect the MCP server and try again.");
  const handler = getToolHandler(frame.tool);
  if (!handler) throw new Error(`Unknown tool: ${frame.tool}`);
  // Tracked so Stop rejects it at once (4.7), wherever it is waiting.
  return runTracked(frame.clientId ?? -1, frame.requestId, async (signal) => {
    // One answer budget for every prompt this call may open (gate + scan + confirms).
    const ctx = { agentKey: agent.agentKey, deadline: callDeadline(), signal };
    await gate(frame.tool, frame.args, ctx);
    // Display only (phase 5): the glow and cursor label show on the tab while the call runs.
    const auto = await readAutoMode().catch(() => false);
    return withOverlay(overlayTabId(frame.args), overlayLabel(agent.client), signal, async () => handler(frame.args, ctx), auto);
  });
}

try {
  void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});
  void chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});
} catch {}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isOwnPage(sender)) return false;
  if (typeof message !== "object" || message === null) return false;

  if (message.type === "sprout-status") {
    sendResponse({ status, agents: listAgents() });
  }
  // Popup and dashboard Stop buttons (4.7). Extension pages only (checked above).
  if (message.type === "sprout-stop") {
    void stopAll(message.from === "dashboard" ? "dashboard Stop" : "popup Stop").then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "dashboard" || !isOwnPage(port.sender)) {
    port.disconnect();
    return;
  }
  dashboards.add(port);
  port.onDisconnect.addListener(() => dashboards.delete(port));
  void pushTo(port);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "allowPrivateHosts" in changes) broadcast();
});

startTransport({
  onTool: runTool,
  onStatus: (next) => {
    status = next;
    broadcast();
  },
  onAgentsChanged: agentsChanged,
});