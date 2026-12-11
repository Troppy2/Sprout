import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkerState } from "../../src/background-state";
import {
  agentSummary,
  countLabel,
  dashboardView,
  flagRows,
  NO_AGENTS_HINT,
  sitesFromGrants,
} from "../../src/dashboard/view";

const agent = (client: string, tabCount: number, slot = 1) => ({
  clientId: slot,
  client,
  clientVersion: "1.2",
  serverVersion: "0.1.0",
  agentKey: `${client}#${slot}`,
  tabCount,
});

const state = (over: Partial<WorkerState> = {}): WorkerState => ({
  type: "state",
  status: "connected",
  agents: [],
  allowPrivateHosts: false,
  ...over,
});

describe("status wording (5.5 S1 to S3)", () => {
  it("one empty-agents hint, used by the band and the clients check", () => {
    const view = dashboardView(state());
    expect(view.band).toMatchObject({ state: "idle", title: "Ready", detail: NO_AGENTS_HINT });
    expect(view.checks.find((c) => c.name.startsWith("Clients"))?.fix).toBe(NO_AGENTS_HINT);
  });

  it("connected agents with no tabs are not shown as working", () => {
    const view = dashboardView(state({ agents: [agent("codex", 0)] }));
    expect(view.band.state).toBe("idle");
    expect(view.band.title).toBe("1 agent connected");
  });

  it("working counts only agents with tabs", () => {
    const view = dashboardView(state({ agents: [agent("codex", 2), agent("opencode", 0, 2), agent("cursor", 1, 3)] }));
    expect(view.band).toMatchObject({ state: "working", title: "2 agents working" });
  });

  it("each agent view carries its agentKey (Go to tabs)", () => {
    const view = dashboardView(state({ agents: [agent("codex", 1)] }));
    expect(view.agents[0].agentKey).toBe("codex#1");
  });
});

describe("agentSummary (5.5 P2)", () => {
  it("state and tab count in plain words", () => {
    expect(agentSummary({ state: "working", tabCount: 2 })).toBe("Working, 2 tabs");
    expect(agentSummary({ state: "working", tabCount: 1 })).toBe("Working, 1 tab");
    expect(agentSummary({ state: "idle", tabCount: 0 })).toBe("Idle, no tabs");
  });
});

describe("countLabel (5.5 D10, P3)", () => {
  it("empty at zero so it never repeats the empty state", () => {
    expect(countLabel(0, "flagged page", "flagged pages")).toBe("");
    expect(countLabel(1, "flagged page", "flagged pages")).toBe("1 flagged page");
    expect(countLabel(3, "site", "sites")).toBe("3 sites");
  });
});

describe("flag rows show your answer and when (5.5 D3)", () => {
  const flag = (key: string, verdict: "dangerous" | "suspicious") => ({ key, page: "https://a.example/p", verdict, at: 0, signals: [] });
  const day = () => "2 Dec";

  it("Continued, Left, or Flagged with the date", () => {
    const rows = flagRows([flag("a", "dangerous"), flag("b", "dangerous"), flag("c", "suspicious")], { a: "continue", b: "leave" }, day);
    expect(rows.map((r) => r.status)).toEqual(["Continued on 2 Dec", "Left on 2 Dec", "Flagged on 2 Dec"]);
    expect(rows.map((r) => r.tone)).toEqual(["danger", "danger", "caution"]);
  });

  it("ignores decision values that are not continue or leave", () => {
    const rows = flagRows([flag("a", "dangerous")], { a: "<b>yes</b>" } as never, day);
    expect(rows[0].status).toBe("Flagged on 2 Dec");
  });
});

describe("sites keep a row switched Off this visit (5.5 D5)", () => {
  it("a kept origin with no grant shows as none, sorted in", () => {
    const sites = sitesFromGrants({ "https://c.com": "act" }, ["https://b.com"]);
    expect(sites.map((s) => [s.origin, s.tier])).toEqual([
      ["https://b.com", "none"],
      ["https://c.com", "act"],
    ]);
  });

  it("a kept origin that is granted again is listed once", () => {
    const sites = sitesFromGrants({ "https://b.com": "look" }, ["https://b.com"]);
    expect(sites).toEqual([{ origin: "https://b.com", tier: "look", since: "" }]);
  });
});

describe("focusAgent (5.5 D1)", () => {
  afterEach(() => {
    vi.doUnmock("../../src/lib/group");
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function load(tabs: Array<{ tabId: number }>) {
    vi.resetModules();
    vi.doMock("../../src/lib/group", () => ({ listAgentTabs: vi.fn(async () => tabs) }));
    const chromeStub = {
      tabs: { get: vi.fn(async (id: number) => ({ id, windowId: 40 })), update: vi.fn(async () => ({})) },
      windows: { update: vi.fn(async () => ({})) },
    };
    vi.stubGlobal("chrome", chromeStub);
    const { focusAgent } = await import("../../src/dashboard/focus");
    return { focusAgent, chromeStub };
  }

  it("activates the agent's first tab and focuses its window", async () => {
    const { focusAgent, chromeStub } = await load([{ tabId: 7 }, { tabId: 8 }]);
    expect(await focusAgent("codex#1")).toBe(true);
    expect(chromeStub.tabs.update).toHaveBeenCalledWith(7, { active: true });
    expect(chromeStub.windows.update).toHaveBeenCalledWith(40, { focused: true });
  });

  it("returns false with no tabs and touches nothing", async () => {
    const { focusAgent, chromeStub } = await load([]);
    expect(await focusAgent("codex#1")).toBe(false);
    expect(chromeStub.tabs.update).not.toHaveBeenCalled();
  });
});
