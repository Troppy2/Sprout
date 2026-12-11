import type { LoginHandle } from "../vault/logins";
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

/** The one sentence for "no agent yet", on every screen (5.5 S2). */
export const NO_AGENTS_HINT = "Add Sprout to your agent's MCP settings, then ask it to use Sprout.";

/** "" at zero, so a count never repeats an empty state (5.5 D10). */
export function countLabel(n: number, one: string, many: string): string {
  if (n <= 0) return "";
  return n === 1 ? `1 ${one}` : `${n} ${many}`;
}

/** "Working, 2 tabs" / "Idle, no tabs" (popup and dashboard rows). */
export function agentSummary(agent: Pick<AgentView, "state" | "tabCount">): string {
  const tabs = agent.tabCount === 0 ? "no tabs" : agent.tabCount === 1 ? "1 tab" : `${agent.tabCount} tabs`;
  return `${agent.state === "working" ? "Working" : "Idle"}, ${tabs}`;
}

function bandFor(connected: boolean, agents: AgentView[]): DashboardView["band"] {
  if (!connected) return OFFLINE_BAND;
  if (agents.length === 0) return { state: "idle", title: "Ready", detail: NO_AGENTS_HINT };
  const working = agents.filter((a) => a.state === "working").length;
  if (working === 0) {
    return {
      state: "idle",
      title: agents.length === 1 ? "1 agent connected" : `${agents.length} agents connected`,
      detail: agents.length === 1 ? "Waiting for it to open a tab." : "Waiting for them to open a tab.",
    };
  }
  return {
    state: "working",
    title: working === 1 ? "1 agent working" : `${working} agents working`,
    detail: "Each agent works only in its own green tab group.",
  };
}

export function dashboardView(state: WorkerState): DashboardView {
  const connected = state.status === "connected";

  const agents: AgentView[] = state.agents.map((agent) => ({
    agentKey: agent.agentKey,
    name: groupTitle(agent.agentKey),
    state: agent.tabCount > 0 ? "working" : "idle",
    activity: `${agent.client} ${agent.clientVersion}`.trim(),
    tabCount: agent.tabCount,
  }));

  const band = state.status === "connecting" ? CHECKING_BAND : bandFor(connected, agents);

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
      : { status: "warn", name: "Clients: none connected", fix: NO_AGENTS_HINT },
  ];

  if (state.allowPrivateHosts) {
    checks.push({ status: "warn", name: "Local addresses are allowed", fix: "Turn this off in Settings when you are done with local test pages." });
  }

  return { band, agents, checks };
}

/** `keep`: origins switched Off this visit, so the row stays under the cursor (5.5 D5). */
export function sitesFromGrants(grants: GrantMap, keep: string[] = []): SiteView[] {
  const tiers = new Map<string, SiteView["tier"]>();
  for (const origin of keep) tiers.set(origin, "none");
  for (const [origin, tier] of Object.entries(grants)) {
    if (tier === "look" || tier === "act") tiers.set(origin, tier);
  }
  return [...tiers]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([origin, tier]) => ({ origin, tier, since: "" }));
}

/** One Flagged pages row. Reasons come from the rubric, never from page excerpts. */
export interface FlagRow {
  key: string;
  page: string;
  verdict: string;
  /** Colour of the verdict text. */
  tone: "danger" | "caution";
  /** Your answer and the day: "Continued on 2 Dec" (5.5 D3). */
  status: string;
  reasons: string;
}

const shortDay = (at: number) => new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });

export function flagRows(
  list: FlaggedPage[],
  decisions: Record<string, unknown> = {},
  day: (at: number) => string = shortDay,
): FlagRow[] {
  return list.map((f) => {
    const fired = new Set(f.signals.map((s) => s.rule));
    const answer = Object.hasOwn(decisions, f.key) ? decisions[f.key] : undefined;
    const word = answer === "continue" ? "Continued" : answer === "leave" ? "Left" : "Flagged";
    return {
      key: f.key,
      page: f.page,
      tone: f.verdict === "dangerous" ? "danger" : "caution",
      status: `${word} on ${day(f.at)}`,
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

export interface LoginRow {
  handle: string;
  origin: string;
  username: string;
  approved: string;
}

/** Saved logins (4.11), sorted by site. Only the handle view: no secret ever reaches the page. */
export function loginRows(list: LoginHandle[]): LoginRow[] {
  return [...list]
    .sort((a, b) => a.origin.localeCompare(b.origin) || a.handle.localeCompare(b.handle))
    .map((l) => ({ handle: l.handle, origin: l.origin, username: l.username, approved: l.approved ? "Agents may use" : "Asks on first use" }));
}
