/**
 * Extension side of native messaging: one port to the Sprout host, which
 * multiplexes every MCP server. An open native port also keeps the MV3 worker
 * alive, so no heartbeat is needed.
 *
 * Read first:
 *  - https://developer.chrome.com/docs/extensions/reference/api/runtime#method-connectNative
 *  - https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle
 */
import { HOST_NAME, type ClientJoinedFrame, type ToolFrame } from "../../server/src/protocol";
import { errorMessage } from "./lib/errors";

export type TransportStatus = "connected" | "connecting" | "disconnected";

export interface AgentInfo {
  clientId: number;
  client: string;
  clientVersion: string;
  serverVersion: string;
  /** Stable key for tab groups: "<client>#<n>", n = lowest free slot for that client name (2.8). */
  agentKey: string;
}

export interface TransportHandlers {
  /** A tool call. Resolve with data or throw; the transport sends the reply. */
  onTool: (frame: ToolFrame, agent: AgentInfo | undefined) => Promise<unknown>;
  onStatus: (status: TransportStatus) => void;
  onAgentsChanged: (agents: AgentInfo[]) => void;
}

const BACKOFF_START_MS = 1_000;
const BACKOFF_CAP_MS = 30_000;
/** Not installed: retrying fast only spams Chrome's log. */
const NOT_INSTALLED_RETRY_MS = 60_000;

let handlers: TransportHandlers | undefined;
let port: chrome.runtime.Port | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let backoff = BACKOFF_START_MS;
let lastError: string | undefined;
const agents = new Map<number, AgentInfo>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function startTransport(next: TransportHandlers): void {
  handlers = next;
  connect();
}

function connect(): void {
  if (!handlers || port) return;
  handlers.onStatus("connecting");

  const opened = chrome.runtime.connectNative(HOST_NAME);
  port = opened;

  opened.onMessage.addListener((frame: unknown) => handleHostFrame(frame));
  opened.onDisconnect.addListener(() => {
    // lastError is only readable inside this listener.
    lastError = chrome.runtime.lastError?.message ?? "The Sprout host closed the connection.";
    if (port !== opened) return;
    port = undefined;
    agents.clear();
    handlers?.onAgentsChanged([]);
    handlers?.onStatus("disconnected");
    scheduleReconnect(/not found/i.test(lastError));
  });

  // connectNative has no "open" event: a missing host shows up as an immediate
  // disconnect. Report connected now; onDisconnect corrects it.
  handlers.onStatus("connected");
}

function scheduleReconnect(notInstalled: boolean): void {
  if (reconnectTimer) return;
  const delay = notInstalled ? NOT_INSTALLED_RETRY_MS : backoff;
  if (!notInstalled) backoff = Math.min(backoff * 2, BACKOFF_CAP_MS);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    connect();
  }, delay);
}

function lowestFreeSlot(client: string): number {
  const used = new Set(
    [...agents.values()].filter((a) => a.client === client).map((a) => Number(a.agentKey.split("#").pop())),
  );
  let n = 1;
  while (used.has(n)) n++;
  return n;
}

function addAgent(frame: ClientJoinedFrame): void {
  const client = frame.client.trim() || "unknown";
  agents.set(frame.clientId, {
    clientId: frame.clientId,
    client,
    clientVersion: frame.clientVersion,
    serverVersion: frame.serverVersion,
    agentKey: `${client}#${lowestFreeSlot(client)}`,
  });
  handlers?.onAgentsChanged(listAgents());
}

/** One frame from the host. Anything malformed is dropped. */
export function handleHostFrame(frame: unknown): void {
  if (!isRecord(frame)) return;

  switch (frame.type) {
    case "client-joined":
      if (typeof frame.clientId === "number" && typeof frame.client === "string") {
        addAgent({
          type: "client-joined",
          clientId: frame.clientId,
          client: frame.client,
          clientVersion: String(frame.clientVersion ?? ""),
          serverVersion: String(frame.serverVersion ?? ""),
        });
      }
      return;

    case "client-left":
      if (typeof frame.clientId === "number" && agents.delete(frame.clientId)) {
        handlers?.onAgentsChanged(listAgents());
      }
      return;

    case "tool":
      if (
        typeof frame.requestId === "number" &&
        typeof frame.clientId === "number" &&
        typeof frame.tool === "string" &&
        isRecord(frame.args)
      ) {
        void runTool(frame as unknown as ToolFrame);
      }
      return;

    case "error":
      lastError = typeof frame.message === "string" ? frame.message : lastError;
      return;
  }
}

async function runTool(frame: ToolFrame): Promise<void> {
  const target = port;
  const base = { type: "reply" as const, requestId: frame.requestId, clientId: frame.clientId };
  let reply: Record<string, unknown>;
  try {
    const data = await handlers!.onTool(frame, agents.get(frame.clientId!));
    reply = { ...base, data };
  } catch (error) {
    reply = { ...base, error: errorMessage(error) };
  }

  // The port may have died while the tool ran; the server already got connection_lost.
  if (!target || target !== port) return;
  try {
    target.postMessage(reply);
  } catch (error) {
    // Too large for Chrome's 1 MB host limit, or the port just closed.
    try {
      target.postMessage({ ...base, error: `Sprout could not send the result: ${errorMessage(error)}` });
    } catch {
      // port is gone
    }
  }
}

/** The current agents, for the dashboard. */
export function listAgents(): AgentInfo[] {
  return [...agents.values()];
}

/** The last connectNative failure, for the dashboard setup check. */
export function lastTransportError(): string | undefined {
  return lastError;
}
