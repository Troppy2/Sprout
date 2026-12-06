// Phase 2, step 2.9: worker state -> what the dashboard shows. Pure, no DOM.
import { describe, expect, it } from "vitest";
import { dashboardView } from "../../src/dashboard/view";
import type { WorkerState } from "../../src/background-state";

const agent = (clientId: number, client: string, slot = 1) => ({
  clientId,
  client,
  clientVersion: "1.2",
  serverVersion: "0.1.0",
  agentKey: `${client}#${slot}`,
  tabCount: 2,
});

const state = (over: Partial<WorkerState> = {}): WorkerState => ({
  type: "state",
  status: "connected",
  agents: [],
  allowPrivateHosts: false,
  ...over,
});

describe("dashboardView", () => {
  it("connected with no agents: idle band, host check ok", () => {
    const view = dashboardView(state());
    expect(view.band.state).toBe("idle");
    expect(view.checks[0]).toMatchObject({ status: "ok", name: "Sprout host linked" });
    expect(view.agents).toEqual([]);
  });

  it("lists each agent by its group title with version and tab count", () => {
    const view = dashboardView(state({ agents: [agent(1, "opencode"), agent(2, "opencode", 2)] }));
    expect(view.agents.map((a) => a.name)).toEqual(["Sprout: opencode", "Sprout: opencode 2"]);
    expect(view.agents[0]).toMatchObject({ tabCount: 2, activity: "opencode 1.2" });
    expect(view.band.state).toBe("working");
    expect(view.checks.find((c) => c.name.startsWith("Clients"))).toMatchObject({ status: "ok" });
  });

  it("disconnected: offline band and the connectNative error as the fix", () => {
    const view = dashboardView(state({ status: "disconnected", hostError: "Specified native messaging host not found." }));
    expect(view.band.state).toBe("offline");
    expect(view.checks[0].status).toBe("fail");
    expect(view.checks[0].fix).toContain("register-host");
  });

  it("warns while local addresses are allowed", () => {
    const view = dashboardView(state({ allowPrivateHosts: true }));
    expect(view.checks.some((c) => c.status === "warn" && /local addresses/i.test(c.name))).toBe(true);
  });
});
