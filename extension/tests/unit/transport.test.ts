import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { freshChrome } from "../helpers/setup";
import type { AgentInfo, TransportHandlers } from "../../src/transport";

let fake: FakeChrome;

let transport: typeof import("../../src/transport");

let handlers: TransportHandlers & {
  onTool: ReturnType<typeof vi.fn>;
  onStatus: ReturnType<typeof vi.fn>;
  onAgentsChanged: ReturnType<typeof vi.fn>;
};

const joined = (clientId: number, client = "opencode") => ({
  type: "client-joined",
  clientId,
  client,
  clientVersion: "1.0",
  serverVersion: "0.1.0",
});

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  fake = freshChrome();
  transport = await import("../../src/transport");
  handlers = {
    onTool: vi.fn(async () => "ok"),
    onStatus: vi.fn(),
    onAgentsChanged: vi.fn(),
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const port = (i = 0) => fake.chrome.nativePorts[i];

describe("transport", () => {
  it("startTransport calls connectNative with com.sprout.host", () => {
    transport.startTransport(handlers);
    expect(fake.chrome.runtime.connectNative).toHaveBeenCalledWith("com.sprout.host");
    expect(handlers.onStatus).toHaveBeenCalledWith("connected");
  });

  it("client-joined and client-left update listAgents and call onAgentsChanged", () => {
    transport.startTransport(handlers);
    port().emitMessage(joined(1));
    port().emitMessage(joined(2));
    port().emitMessage(joined(3, "codex"));

    const keys = transport.listAgents().map((a) => a.agentKey);
    expect(keys).toEqual(["opencode#1", "opencode#2", "codex#1"]);
    expect(handlers.onAgentsChanged).toHaveBeenCalledTimes(3);

    port().emitMessage({ type: "client-left", clientId: 1 });
    expect(transport.listAgents().map((a) => a.clientId)).toEqual([2, 3]);

    port().emitMessage(joined(4));
    expect(transport.listAgents().find((a) => a.clientId === 4)?.agentKey).toBe("opencode#1");
  });

  it("a tool frame runs onTool and posts a reply with the same requestId and clientId", async () => {
    transport.startTransport(handlers);
    port().emitMessage(joined(7));
    port().emitMessage({ type: "tool", requestId: 3, clientId: 7, tool: "ping", args: { a: 1 } });
    await flush();

    const [frame, agent] = handlers.onTool.mock.calls[0] as [unknown, AgentInfo];
    expect(frame).toMatchObject({ tool: "ping", args: { a: 1 } });
    expect(agent.agentKey).toBe("opencode#1");
    expect(port().posted).toEqual([{ type: "reply", requestId: 3, clientId: 7, data: "ok" }]);
  });

  it("a throwing onTool posts {error} instead of data", async () => {
    handlers.onTool.mockRejectedValueOnce(new Error("boom"));
    transport.startTransport(handlers);
    port().emitMessage(joined(1));
    port().emitMessage({ type: "tool", requestId: 1, clientId: 1, tool: "x", args: {} });
    await flush();
    expect(port().posted).toEqual([{ type: "reply", requestId: 1, clientId: 1, error: "boom" }]);
  });

  it("drops malformed frames without calling onTool", async () => {
    transport.startTransport(handlers);
    for (const bad of [null, "x", { type: "tool" }, { type: "tool", requestId: "1", clientId: 1, tool: "x", args: {} }]) {
      port().emitMessage(bad);
    }
    await flush();
    expect(handlers.onTool).not.toHaveBeenCalled();
    expect(port().posted).toEqual([]);
  });

  it("hostExit reports disconnected, clears agents, and reconnects after backoff (use fake timers)", () => {
    transport.startTransport(handlers);
    port().emitMessage(joined(1));
    port().hostExit();

    expect(handlers.onStatus).toHaveBeenLastCalledWith("disconnected");
    expect(transport.listAgents()).toEqual([]);
    expect(fake.chrome.nativePorts).toHaveLength(1);

    vi.advanceTimersByTime(1_000);
    expect(fake.chrome.nativePorts).toHaveLength(2);

    port(1).hostExit();
    vi.advanceTimersByTime(1_999);
    expect(fake.chrome.nativePorts).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(fake.chrome.nativePorts).toHaveLength(3);
  });

  it("backoff resets once a connection stays up 5 s (BB-051)", () => {
    transport.startTransport(handlers);
    port().hostExit();
    vi.advanceTimersByTime(1_000);
    port(1).hostExit();
    vi.advanceTimersByTime(2_000);
    expect(fake.chrome.nativePorts).toHaveLength(3);

    // third connection is healthy for 5 s, then drops: retry is fast again
    vi.advanceTimersByTime(5_000);
    port(2).hostExit();
    vi.advanceTimersByTime(1_000);
    expect(fake.chrome.nativePorts).toHaveLength(4);
  });

  it("'host not found' retries every 10 s (BB-050: 60 s outlived the worker)", () => {
    transport.startTransport(handlers);
    port().hostExit("Specified native messaging host not found.");
    expect(transport.lastTransportError()).toContain("not found");

    vi.advanceTimersByTime(9_999);
    expect(fake.chrome.nativePorts).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(fake.chrome.nativePorts).toHaveLength(2);
  });
});
