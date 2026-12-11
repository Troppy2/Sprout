// Phase 5: the worker shows the overlay around tool calls that passed the gate,
// labelled with the agent's client name, and hides it when the agent leaves.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { freshChrome } from "../helpers/setup";

let fake: FakeChrome;
const calls = { with: [] as Array<{ tabId: number | undefined; label: string; signal: unknown }>, hide: [] as number[] };
let gateRefuses = false;

beforeEach(async () => {
  fake = freshChrome();
  calls.with = [];
  calls.hide = [];
  gateRefuses = false;
  vi.doMock("../../src/policy/gate", async (orig) => ({
    ...(await orig<typeof import("../../src/policy/gate")>()),
    gate: async () => {
      if (gateRefuses) throw new Error("Refused: needs_grant");
    },
  }));
  vi.doMock("../../src/tools/index", () => ({
    getToolHandler: () => async () => "done",
  }));
  vi.doMock("../../src/lib/group", async (orig) => ({
    ...(await orig<typeof import("../../src/lib/group")>()),
    listAgentTabs: async (key: string) => (key === "codex#1" ? [{ tabId: 7, url: "", title: "" }, { tabId: 8, url: "", title: "" }] : []),
  }));
  vi.doMock("../../src/overlay/overlay", async (orig) => ({
    ...(await orig<typeof import("../../src/overlay/overlay")>()),
    withOverlay: async (tabId: number | undefined, label: string, signal: unknown, run: () => Promise<unknown>) => {
      calls.with.push({ tabId, label, signal });
      return run();
    },
    hideOverlay: async (tabId: number) => {
      calls.hide.push(tabId);
    },
  }));
  await import("../../src/background");
});

afterEach(() => {
  vi.doUnmock("../../src/policy/gate");
  vi.doUnmock("../../src/tools/index");
  vi.doUnmock("../../src/lib/group");
  vi.doUnmock("../../src/overlay/overlay");
  vi.unstubAllGlobals();
});

const port = () => fake.chrome.nativePorts[0];
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const join = (clientId: number, client: string) =>
  port().emitMessage({ type: "client-joined", clientId, client, clientVersion: "1", serverVersion: "0.1.0" });

describe("overlay wiring in the worker", () => {
  it("wraps a tool call on a tab, labelled with the client name, with the call's abort signal", async () => {
    join(1, "codex");
    port().emitMessage({ type: "tool", requestId: 1, clientId: 1, tool: "read_page", args: { tabId: 7 } });
    await tick();
    expect(port().posted[0]).toMatchObject({ requestId: 1, data: "done" });
    expect(calls.with).toHaveLength(1);
    expect(calls.with[0].tabId).toBe(7);
    expect(calls.with[0].label).toBe("codex");
    expect(calls.with[0].signal).toBeInstanceOf(AbortSignal);
  });

  it("a call the gate refuses never shows the overlay", async () => {
    gateRefuses = true;
    join(1, "codex");
    port().emitMessage({ type: "tool", requestId: 1, clientId: 1, tool: "read_page", args: { tabId: 7 } });
    await tick();
    expect(port().posted[0]).toMatchObject({ requestId: 1, error: "Refused: needs_grant" });
    expect(calls.with).toHaveLength(0);
  });

  it("a tool with no tab passes no tab id", async () => {
    join(1, "codex");
    port().emitMessage({ type: "tool", requestId: 1, clientId: 1, tool: "tabs_context", args: {} });
    await tick();
    expect(calls.with[0].tabId).toBeUndefined();
  });

  it("removes the overlay from the agent's tabs when it leaves", async () => {
    join(1, "codex");
    join(2, "opencode");
    port().emitMessage({ type: "client-left", clientId: 1 });
    await vi.waitFor(() => expect(calls.hide.sort()).toEqual([7, 8]));
  });

  it("removes every agent's overlay when the host connection drops", async () => {
    join(1, "codex");
    port().hostExit();
    await vi.waitFor(() => expect(calls.hide.sort()).toEqual([7, 8]));
  });
});
