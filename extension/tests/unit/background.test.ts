// Phase 2, steps 2.6, 2.7, 2.9: the worker talks to the native host only.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { freshChrome } from "../helpers/setup";

let fake: FakeChrome;

beforeEach(async () => {
  fake = freshChrome();
  await import("../../src/background");
});

afterEach(() => vi.unstubAllGlobals());

const port = () => fake.chrome.nativePorts[0];
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function popupMessage(message: unknown): Promise<unknown> {
  const [listener] = fake.chrome.runtime.onMessage.listeners;
  return new Promise((resolve) => {
    listener(message, { id: fake.chrome.runtime.id }, resolve);
  });
}

function join(clientId: number, client = "opencode") {
  port().emitMessage({ type: "client-joined", clientId, client, clientVersion: "1", serverVersion: "0.1.0" });
}

describe("worker transport", () => {
  it("connects to the native host on start, with no WebSocket and no token", () => {
    expect(fake.chrome.runtime.connectNative).toHaveBeenCalledWith("com.sprout.host");
    expect(fake.chrome.nativePorts).toHaveLength(1);
  });

  it("runs a tool for a joined agent and replies to that client", async () => {
    join(4);
    port().emitMessage({ type: "tool", requestId: 9, clientId: 4, tool: "ping", args: {} });
    await tick();
    expect(port().posted).toEqual([{ type: "reply", requestId: 9, clientId: 4, data: "pong" }]);
  });

  it("an unknown tool gets an error reply", async () => {
    join(1);
    port().emitMessage({ type: "tool", requestId: 1, clientId: 1, tool: "nope", args: {} });
    await tick();
    expect(port().posted[0]).toMatchObject({ requestId: 1, error: "Unknown tool: nope" });
  });

  it("a tool from a client that never joined is refused", async () => {
    port().emitMessage({ type: "tool", requestId: 1, clientId: 99, tool: "ping", args: {} });
    await tick();
    expect(port().posted[0]).toMatchObject({ requestId: 1, clientId: 99 });
    expect((port().posted[0] as { error: string }).error).toMatch(/unknown agent/i);
  });

  it("the popup gets the status and the live agents", async () => {
    join(1);
    join(2, "codex");
    const reply = (await popupMessage({ type: "sprout-status" })) as { status: string; agents: Array<{ client: string }> };
    expect(reply.status).toBe("connected");
    expect(reply.agents.map((a) => a.client)).toEqual(["opencode", "codex"]);
  });

  it("ignores messages from content scripts", () => {
    const [listener] = fake.chrome.runtime.onMessage.listeners;
    const respond = vi.fn();
    listener({ type: "sprout-status" }, { id: fake.chrome.runtime.id, tab: { id: 1 } }, respond);
    expect(respond).not.toHaveBeenCalled();
  });
});

/** A runtime.Port the way the worker's onConnect sees it. */
function dashboardPort(sender: chrome.runtime.MessageSender = { id: "fakeextensionidfakeextensionidab", url: "chrome-extension://x/dashboard/dashboard.html" }) {
  const posted: unknown[] = [];
  const disconnectListeners: Array<() => void> = [];
  const port = {
    name: "dashboard",
    sender,
    posted,
    postMessage: (m: unknown) => posted.push(m),
    disconnect: vi.fn(),
    onDisconnect: { addListener: (fn: () => void) => disconnectListeners.push(fn) },
    onMessage: { addListener: () => {} },
    close: () => disconnectListeners.forEach((fn) => fn()),
  };
  for (const listener of fake.chrome.runtime.onConnect.listeners) listener(port);
  return port;
}

describe("dashboard push (2.9)", () => {
  it("a dashboard port gets the state on connect and on every agent change", async () => {
    const port = dashboardPort();
    await tick();
    expect(port.posted.at(-1)).toMatchObject({ type: "state", status: "connected", agents: [] });

    join(1);
    await tick();
    expect(port.posted.at(-1)).toMatchObject({ agents: [{ client: "opencode", agentKey: "opencode#1" }] });

    port.close();
    join(2);
    await tick();
    expect((port.posted.at(-1) as { agents: unknown[] }).agents).toHaveLength(1);
  });

  it("carries the host error and the private-hosts setting", async () => {
    await fake.chrome.storage.local.set({ allowPrivateHosts: true });
    fake.chrome.nativePorts[0].hostExit("Specified native messaging host not found.");
    const port = dashboardPort();
    await tick();
    expect(port.posted.at(-1)).toMatchObject({ status: "disconnected", hostError: expect.stringContaining("not found"), allowPrivateHosts: true });
  });

  it("refuses a port from a content script or another extension", () => {
    const fromTab = dashboardPort({ id: "fakeextensionidfakeextensionidab", tab: { id: 3 } as chrome.tabs.Tab });
    const foreign = dashboardPort({ id: "someoneelse" });
    expect(fromTab.disconnect).toHaveBeenCalled();
    expect(foreign.disconnect).toHaveBeenCalled();
    expect(fromTab.posted).toEqual([]);
  });
});
