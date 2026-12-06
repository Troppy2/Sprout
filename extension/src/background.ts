/**
 * MV3 service worker: native host client and tool dispatcher.
 *
 * It sleeps when idle and loses every module variable, so every listener is
 * registered at the top level, synchronously. An open native port keeps it awake.
 */
import "./lib/downloads"; // registers the downloads hold (SEC-068)
import { getToolHandler } from "./tools/index";
import type { WorkerState } from "./background-state";
import { listAgentTabs } from "./lib/group";
import { readAllowPrivateHosts } from "./lib/settings";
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

function broadcast(): void {
  for (const port of dashboards) void pushTo(port);
  // The popup may not be open; a missing receiver is not an error.
  void chrome.runtime.sendMessage({ type: "sprout-status", status, agents: listAgents() }).catch(() => {});
}

/** Only our own extension pages, never a content script (2.9). */
function isOwnPage(sender: chrome.runtime.MessageSender | undefined): boolean {
  return sender?.id === chrome.runtime.id && !sender.tab;
}

async function runTool(frame: ToolFrame, agent: AgentInfo | undefined): Promise<unknown> {
  if (!agent) throw new Error("Refused: unknown agent. Reconnect the MCP server and try again.");

  const handler = getToolHandler(frame.tool);
  if (!handler) throw new Error(`Unknown tool: ${frame.tool}`);

  return handler(frame.args, { agentKey: agent.agentKey });
}

// Content scripts are not trusted contexts: keep the agent group map out of their reach (SEC-037).
try {
  void chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});
  void chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});
} catch {
  // Older Chrome builds: the default access level stays.
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only our own extension pages (the popup) may ask.
  if (!isOwnPage(sender)) return false;
  if (typeof message !== "object" || message === null) return false;

  if (message.type === "sprout-status") {
    sendResponse({ status, agents: listAgents() });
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
  onAgentsChanged: broadcast,
});
