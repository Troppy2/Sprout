/**
 * Dashboard page (opened from the popup and as the extension's options page).
 *
 * Rule: every value that came from a page, a model, or an MCP client is set
 * with textContent, never innerHTML.
 */

import type { WorkerState } from "../background-state";
import { readGrants, setTier, type Tier } from "../policy/grants";
import { clearHalt, HALT_KEY, readHalt } from "../policy/halt";
import { clearFlag, listFlagged, LOCAL_KEY as FLAGS_KEY } from "../security/scan-cache";
import { CHECKING_BAND, dashboardView, flagRows, pausedBand, sitesFromGrants } from "./view";

export type BandState = "working" | "idle" | "paused" | "offline";
export type CheckStatus = "ok" | "warn" | "fail";

export interface AgentView {
  name: string;
  state: "working" | "idle";
  activity: string;
  tabCount: number;
}

export interface SiteView {
  origin: string;
  tier: "none" | "look" | "act";
  since: string;
}

export interface CheckView {
  status: CheckStatus;
  name: string;
  fix?: string;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`dashboard: missing #${id}`);
  return node as T;
}

function clone(templateId: string): HTMLElement {
  const template = el<HTMLTemplateElement>(templateId);
  const first = template.content.firstElementChild;
  if (!first) throw new Error(`dashboard: empty template #${templateId}`);
  return first.cloneNode(true) as HTMLElement;
}

function setField(row: HTMLElement, field: string, value: string): void {
  const node = row.querySelector<HTMLElement>(`[data-field="${field}"]`);
  if (node) node.textContent = value;
}

export function renderBand(state: BandState, title: string, detail: string): void {
  el("band").dataset.state = state;
  el("band-title").textContent = title;
  el("band-detail").textContent = detail;
  el("stop").hidden = state === "paused" || state === "offline";
  el("resume").hidden = state !== "paused";
}

export function renderAgents(agents: AgentView[]): void {
  const list = el<HTMLUListElement>("agents");
  list.replaceChildren(
    ...agents.map((agent) => {
      const row = clone("agent-row");
      row.dataset.state = agent.state;
      setField(row, "name", agent.name);
      setField(row, "state", agent.state === "working" ? "Working" : "Idle");
      setField(row, "activity", agent.activity);
      setField(row, "tabs", agent.tabCount === 1 ? "1 tab" : `${agent.tabCount} tabs`);
      return row;
    }),
  );
  el("agents-count").textContent = `${agents.length} connected`;
}

export function renderSites(sites: SiteView[]): void {
  const list = el<HTMLUListElement>("sites");
  list.replaceChildren(
    ...sites.map((site, index) => {
      const row = clone("site-row");
      setField(row, "origin", site.origin);
      setField(row, "since", site.since);
      setField(row, "legend", `Access for ${site.origin}`);
      for (const radio of row.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
        radio.name = `tier-${index}`;
        radio.checked = radio.value === site.tier;
        radio.addEventListener("change", () => {
          if (radio.checked) void setTier(site.origin, radio.value as Tier);
        });
      }
      return row;
    }),
  );
  el("sites-count").textContent = sites.length === 1 ? "1 site" : `${sites.length} sites`;
}

export function renderChecks(checks: CheckView[], checkedAt: Date): void {
  const list = el<HTMLUListElement>("checks");
  list.replaceChildren(
    ...checks.map((check) => {
      const row = clone("check-row");
      row.dataset.status = check.status;
      setField(row, "name", check.name);
      setField(row, "fix", check.fix ?? "");
      return row;
    }),
  );
  el("checked-at").textContent = `Checked at ${checkedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

let lastBand = CHECKING_BAND as { state: BandState; title: string; detail: string };

/** The halt flag wins over the worker's band: paused is what the user must see. */
async function showBand(): Promise<void> {
  const paused = pausedBand(await readHalt());
  const band = paused ?? lastBand;
  renderBand(band.state, band.title, band.detail);
}

export function renderFlags(): Promise<void> {
  return listFlagged()
    .catch(() => [])
    .then((list) => {
      const rows = flagRows(list);
      el<HTMLUListElement>("flags").replaceChildren(
        ...rows.map((flag) => {
          const row = clone("flag-row");
          setField(row, "page", flag.page);
          setField(row, "reasons", flag.reasons);
          setField(row, "verdict", flag.verdict);
          row.querySelector("[data-action=clear-flag]")?.addEventListener("click", () => void clearFlag(flag.key));
          return row;
        }),
      );
      el("flags-count").textContent = rows.length === 1 ? "1 page" : `${rows.length} pages`;
      el("flags-empty").hidden = rows.length > 0;
    });
}

function renderState(state: WorkerState): void {
  const view = dashboardView(state);
  lastBand = view.band;
  void showBand();
  renderAgents(view.agents);
  el("agents-empty").hidden = view.agents.length > 0;
  renderChecks(view.checks, new Date());
  el<HTMLInputElement>("private-hosts").checked = state.allowPrivateHosts;
}

function connectToWorker(): void {
  const port = chrome.runtime.connect({ name: "dashboard" });
  port.onMessage.addListener((message: unknown) => {
    if (typeof message === "object" && message !== null && (message as WorkerState).type === "state") {
      renderState(message as WorkerState);
    }
  });
  // The worker went to sleep or restarted: that is not "not connected".
  port.onDisconnect.addListener(() => {
    lastBand = CHECKING_BAND;
    void showBand();
    setTimeout(connectToWorker, 1_000);
  });
}

el<HTMLInputElement>("private-hosts").addEventListener("change", (event) => {
  void chrome.storage.local.set({ allowPrivateHosts: (event.target as HTMLInputElement).checked });
});

el("change-shortcut").addEventListener("click", () => {
  void chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
});

el("recheck").addEventListener("click", () => location.reload());

async function refreshSites(): Promise<void> {
  const sites = sitesFromGrants(await readGrants().catch(() => ({})));
  renderSites(sites);
  el("sites-empty").hidden = sites.length > 0;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "grants" in changes) void refreshSites();
  if (area === "local" && FLAGS_KEY in changes) void renderFlags();
  if (area === "session" && HALT_KEY in changes) void showBand();
});

el("resume").addEventListener("click", () => void clearHalt());

renderBand(CHECKING_BAND.state, CHECKING_BAND.title, CHECKING_BAND.detail);
connectToWorker();
void refreshSites();
void renderFlags();
void showBand();
