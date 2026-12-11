/**
 * Dashboard page (opened from the popup and as the extension's options page).
 *
 * Rule: every value that came from a page, a model, or an MCP client is set
 * with textContent, never innerHTML.
 */

import { readAutoMode } from "../lib/settings";
import type { WorkerState } from "../background-state";
import { readGrants, setTier, type Tier } from "../policy/grants";
import { clearHalt, HALT_KEY, readHalt } from "../policy/halt";
import { clearFlag, DECISIONS_KEY, listFlagged, LOCAL_KEY as FLAGS_KEY } from "../security/scan-cache";
import { deleteLogin, listLogins, LOGINS_KEY, saveLogin } from "../vault/logins";
import { focusAgent } from "./focus";
import { agentSummary, CHECKING_BAND, countLabel, dashboardView, flagRows, loginRows, pausedBand, sitesFromGrants } from "./view";

export type BandState = "working" | "idle" | "paused" | "offline";
export type CheckStatus = "ok" | "warn" | "fail";

export interface AgentView {
  agentKey: string;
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
      setField(row, "activity", agent.activity);
      setField(row, "summary", agentSummary(agent));
      const go = row.querySelector<HTMLButtonElement>("[data-action=go-to-tabs]");
      if (go) {
        go.disabled = agent.tabCount === 0;
        go.addEventListener("click", () => void focusAgent(agent.agentKey).catch(() => {}));
      }
      return row;
    }),
  );
  el("agents-count").textContent = countLabel(agents.length, "connected", "connected");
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
          if (!radio.checked) return;
          // Keep the row this visit so it does not vanish under the cursor (5.5 D5).
          if (radio.value === "none") keptOff.add(site.origin);
          void setTier(site.origin, radio.value as Tier);
        });
      }
      return row;
    }),
  );
  el("sites-count").textContent = countLabel(sites.length, "site", "sites");
}

export function renderChecks(checks: CheckView[], checkedAt?: Date): void {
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
  if (checkedAt) el("checked-at").textContent = `Checked at ${checkedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

let lastBand = CHECKING_BAND as { state: BandState; title: string; detail: string };

/** The halt flag wins over the worker's band: paused is what the user must see. */
async function showBand(): Promise<void> {
  const paused = pausedBand(await readHalt());
  const band = paused ?? lastBand;
  renderBand(band.state, band.title, band.detail);
}

async function readDecisions(): Promise<Record<string, unknown>> {
  const raw = (await chrome.storage.session.get(DECISIONS_KEY))[DECISIONS_KEY];
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

export function renderFlags(): Promise<void> {
  return Promise.all([listFlagged().catch(() => []), readDecisions().catch(() => ({}))])
    .then(([list, decisions]) => {
      const rows = flagRows(list, decisions);
      el<HTMLUListElement>("flags").replaceChildren(
        ...rows.map((flag) => {
          const row = clone("flag-row");
          row.dataset.tone = flag.tone;
          setField(row, "page", flag.page);
          setField(row, "reasons", flag.reasons);
          setField(row, "verdict", flag.verdict);
          setField(row, "status", flag.status);
          row.querySelector("[data-action=remove-flag]")?.addEventListener("click", () => void clearFlag(flag.key));
          return row;
        }),
      );
      el("flags-count").textContent = countLabel(rows.length, "page", "pages");
      el("flags-empty").hidden = rows.length > 0;
    });
}

function renderState(state: WorkerState): void {
  const view = dashboardView(state);
  lastBand = view.band;
  void showBand();
  renderAgents(view.agents);
  el("agents-empty").hidden = view.agents.length > 0;
  // The time moves only when a check runs: on load and on Check again (5.5 D7).
  renderChecks(view.checks, stampChecks ? new Date() : undefined);
  stampChecks = false;
  el<HTMLInputElement>("private-hosts").checked = state.allowPrivateHosts;
}

let stampChecks = true;
let workerPort: chrome.runtime.Port | undefined;
const keptOff = new Set<string>();

function connectToWorker(): void {
  const port = chrome.runtime.connect({ name: "dashboard" });
  workerPort = port;
  port.onMessage.addListener((message: unknown) => {
    if (typeof message === "object" && message !== null && (message as WorkerState).type === "state") {
      renderState(message as WorkerState);
    }
  });
  // The worker went to sleep or restarted: that is not "not connected".
  port.onDisconnect.addListener(() => {
    if (workerPort !== port) return;
    lastBand = CHECKING_BAND;
    void showBand();
    setTimeout(connectToWorker, 1_000);
  });
}

function showAutoMode(): void {
  void readAutoMode().then((on) => (el<HTMLInputElement>("auto-mode").checked = on));
}
showAutoMode();
el<HTMLInputElement>("auto-mode").addEventListener("change", (event) => {
  void chrome.storage.local.set({ autoMode: (event.target as HTMLInputElement).checked });
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "autoMode" in changes) showAutoMode();
});

el<HTMLInputElement>("private-hosts").addEventListener("change", (event) => {
  void chrome.storage.local.set({ allowPrivateHosts: (event.target as HTMLInputElement).checked });
});

el("change-shortcut").addEventListener("click", () => {
  void chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
});

// Re-ask the worker instead of reloading, so a half-filled login form is kept (5.5 D8).
el("recheck").addEventListener("click", () => {
  stampChecks = true;
  const old = workerPort;
  workerPort = undefined;
  old?.disconnect();
  connectToWorker();
});

async function refreshSites(): Promise<void> {
  const sites = sitesFromGrants(await readGrants().catch(() => ({})), [...keptOff]);
  renderSites(sites);
  el("sites-empty").hidden = sites.length > 0;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "grants" in changes) void refreshSites();
  if (area === "local" && FLAGS_KEY in changes) void renderFlags();
  if (area === "local" && LOGINS_KEY in changes) void renderLogins();
  if (area === "session" && HALT_KEY in changes) void showBand();
  if (area === "session" && DECISIONS_KEY in changes) void renderFlags();
});

el("resume").addEventListener("click", () => void clearHalt());

// Stop all agents (4.7). The worker sets the halt flag, so the band turns to paused.
el("stop").addEventListener("click", () => {
  void chrome.runtime.sendMessage({ type: "sprout-stop", from: "dashboard" }).catch(() => {});
});

/** Saved logins (4.11). The page only ever holds handles; the password goes straight into the vault. */
export function renderLogins(): Promise<void> {
  return listLogins()
    .catch(() => [])
    .then((list) => {
      const rows = loginRows(list);
      el<HTMLUListElement>("logins").replaceChildren(
        ...rows.map((login) => {
          const row = clone("login-row");
          setField(row, "origin", login.origin);
          setField(row, "username", login.username);
          setField(row, "handle", login.handle);
          setField(row, "approved", login.approved);
          // Ask inline first: a deleted login cannot be brought back (5.5 D6).
          const del = row.querySelector<HTMLButtonElement>("[data-action=delete-login]");
          const confirm = row.querySelector<HTMLElement>("[data-confirm]");
          if (del && confirm) {
            del.addEventListener("click", () => {
              del.hidden = true;
              confirm.hidden = false;
              row.querySelector<HTMLButtonElement>("[data-action=keep-login]")?.focus();
            });
            row.querySelector("[data-action=keep-login]")?.addEventListener("click", () => {
              confirm.hidden = true;
              del.hidden = false;
              del.focus();
            });
            row.querySelector("[data-action=confirm-delete]")?.addEventListener("click", () => void deleteLogin(login.handle));
          }
          return row;
        }),
      );
      el("logins-empty").hidden = rows.length > 0;
    });
}

const loginForm = el<HTMLFormElement>("login-form");
const loginError = el("login-error");
el("add-login").addEventListener("click", () => {
  loginForm.hidden = false;
  el<HTMLInputElement>("login-origin").focus();
});
el("cancel-login").addEventListener("click", () => {
  loginForm.reset();
  loginForm.hidden = true;
  loginError.hidden = true;
});
loginForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const password = el<HTMLInputElement>("login-password");
  saveLogin(el<HTMLInputElement>("login-origin").value.trim(), el<HTMLInputElement>("login-username").value, password.value)
    .then(() => {
      loginForm.reset();
      loginForm.hidden = true;
      loginError.hidden = true;
    })
    .catch((err: unknown) => {
      loginError.textContent = err instanceof Error ? err.message : "Could not save the login.";
      loginError.hidden = false;
    })
    .finally(() => {
      password.value = "";
    });
});

el("version").textContent = chrome.runtime.getManifest().version;
renderBand(CHECKING_BAND.state, CHECKING_BAND.title, CHECKING_BAND.detail);
connectToWorker();
void refreshSites();
void renderFlags();
void renderLogins();
void showBand();
