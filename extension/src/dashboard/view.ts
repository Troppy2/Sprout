import type { WorkerState } from "../background-state";
import { groupTitle } from "../lib/group";
import type { AgentView, BandState, CheckView } from "./dashboard";

export interface DashboardView {
  band: { state: BandState; title: string; detail: string };
  agents: AgentView[];
  checks: CheckView[];
}

const REGISTER_FIX = "Run `node scripts/setup.mjs register-host` from the Sprout folder, then reload the extension.";

export const OFFLINE_BAND: DashboardView["band"] = {
  state: "offline",
  title: "Not connected",
  detail: "Chrome has not started the Sprout host yet. Run any Sprout tool from your agent.",
};

function bandFor(connected: boolean, agentCount: number): DashboardView["band"] {
  if (!connected) return OFFLINE_BAND;
  if (agentCount === 0) {
    return { state: "idle", title: "Ready", detail: "No agents connected. Start an MCP client with Sprout configured." };
  }
  return {
    state: "working",
    title: agentCount === 1 ? "1 agent connected" : `${agentCount} agents connected`,
    detail: "Each agent works only in its own green tab group.",
  };
}

export function dashboardView(state: WorkerState): DashboardView {
  const connected = state.status === "connected";

  const agents: AgentView[] = state.agents.map((agent) => ({
    name: groupTitle(agent.agentKey),
    state: agent.tabCount > 0 ? "working" : "idle",
    activity: `${agent.client} ${agent.clientVersion}`.trim(),
    tabCount: agent.tabCount,
  }));

  const band = bandFor(connected, agents.length);

  const checks: CheckView[] = [
    connected
      ? { status: "ok", name: "Sprout host linked" }
      : {
          status: "fail",
          name: "Sprout host not linked",
          fix: /not found/i.test(state.hostError ?? "") ? REGISTER_FIX : (state.hostError ?? REGISTER_FIX),
        },
    agents.length > 0
      ? { status: "ok", name: `Clients: ${state.agents.map((a) => `${a.client} ${a.clientVersion}`).join(", ")}` }
      : { status: "warn", name: "Clients: none connected", fix: "Start OpenCode, Codex, or another MCP client with Sprout configured." },
  ];

  if (state.allowPrivateHosts) {
    checks.push({ status: "warn", name: "Local addresses are allowed", fix: "Turn this off in Settings when you are done with local test pages." });
  }

  return { band, agents, checks };
}
