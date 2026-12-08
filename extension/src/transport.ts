import { HOST_NAME, type ClientJoinedFrame, type ToolFrame } from "../../server/src/protocol";
import { errorMessage } from "./lib/errors";

export type TransportStatus = "connected" | "connecting" | "disconnected";

export interface AgentInfo {
  clientId: number;
  client: string;
  clientVersion: string;
  serverVersion: string;
  agentKey: string;
}

export interface TransportHandlers {
  onTool: (frame: ToolFrame, agent: AgentInfo | undefined) => Promise<unknown>;
  onStatus: (status: TransportStatus) => void;
  onAgentsChanged: (agents: AgentInfo[]) => void;
}

const BACKOFF_START_MS = 1_000;
const BACKOFF_CAP_MS = 30_000;
// Short enough to fire before the worker sleeps (~30 s), so registering the
// host later connects without toggling the extension.
const NOT_INSTALLED_RETRY_MS = 10_000;
// A connection that lives this long was healthy: the next drop retries fast.
const STABLE_MS = 5_000;
let stableTimer: ReturnType<typeof setTimeout> | undefined;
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
  clearTimeout(stableTimer);
  stableTimer = setTimeout(() => {
    if (port === opened) backoff = BACKOFF_START_MS;
  }, STABLE_MS);
  opened.onDisconnect.addListener(() => {
    lastError = chrome.runtime.lastError?.message ?? "The Sprout host closed the connection.";
    if (port !== opened) return;
    clearTimeout(stableTimer);
    port = undefined;
    agents.clear();
    handlers?.onAgentsChanged([]);
    handlers?.onStatus("disconnected");
    scheduleReconnect(/not found/i.test(lastError));
  });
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
  if (!target || target !== port) return;
  try {
    target.postMessage(reply);
  } catch (error) {
    try {
      target.postMessage({ ...base, error: `Sprout could not send the result: ${errorMessage(error)}` });
    } catch {}
  }
}

export function listAgents(): AgentInfo[] {
  return [...agents.values()];
}

export function lastTransportError(): string | undefined {
  return lastError;
}