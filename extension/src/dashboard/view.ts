import type { HaltState } from "../policy/halt";
import { RULES } from "../security/scan";
import type { FlaggedPage } from "../security/scan-cache";
import type { WorkerState } from "../background-state";
import { groupTitle } from "../lib/group";
import type { GrantMap } from "../policy/grants";
import type { AgentView, BandState, CheckView, SiteView } from "./dashboard";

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

/** Shown before the worker answers and while the host is starting: not a failure. */
export const CHECKING_BAND: DashboardView["band"] = {
  state: "offline",
  title: "Connecting",
  detail: "Waiting for the Sprout host. This takes a second.",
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

  const band = state.status === "connecting" ? CHECKING_BAND : bandFor(connected, agents.length);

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

export function sitesFromGrants(grants: GrantMap): SiteView[] {
  return Object.entries(grants)
    .filter((entry): entry is [string, "look" | "act"] => entry[1] === "look" || entry[1] === "act")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([origin, tier]) => ({ origin, tier, since: "" }));
}

/** One Flagged pages row. Reasons come from the rubric, never from page excerpts. */
export interface FlagRow {
  key: string;
  page: string;
  verdict: string;
  reasons: string;
}

export function flagRows(list: FlaggedPage[]): FlagRow[] {
  return list.map((f) => {
    const fired = new Set(f.signals.map((s) => s.rule));
    return {
      key: f.key,
      page: f.page,
      verdict: f.verdict === "dangerous" ? "Dangerous" : f.verdict === "suspicious" ? "Suspicious" : "No signs",
      reasons: RULES.filter((r) => fired.has(r.id))
        .map((r) => r.explain)
        .join(" "),
    };
  });
}

/** The band while halted; null when running. */
export function pausedBand(halt: HaltState): { state: "paused"; title: string; detail: string } | null {
  if (!halt.halted) return null;
  const reason = (halt.reason ?? "Paused").replace(/\.$/, "");
  return { state: "paused", title: "Sprout is paused", detail: `${reason}. Resume when you are ready.` };
}
