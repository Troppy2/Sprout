/**
 * Popup: the same worker state as the dashboard (one model, one wording), in
 * a smaller frame. Every value from an MCP client is set with textContent.
 */
import type { WorkerState } from "../background-state";
import { agentSummary, CHECKING_BAND, countLabel, dashboardView, pausedBand } from "../dashboard/view";
import { clearHalt, HALT_KEY, readHalt } from "../policy/halt";
import { listFlagged, LOCAL_KEY as FLAGS_KEY } from "../security/scan-cache";

type Band = ReturnType<typeof dashboardView>["band"];

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`popup: missing #${id}`);
  return node as T;
}

let lastBand: Band = CHECKING_BAND;

/** The halt flag wins: paused is what the user must see. Stop hides while paused or offline. */
async function showBand(): Promise<void> {
  const band = pausedBand(await readHalt().catch(() => ({ halted: false }))) ?? lastBand;
  el("band").dataset.state = band.state;
  el("band-title").textContent = band.title;
  el("band-detail").textContent = band.detail;
  el("resume").hidden = band.state !== "paused";
  el("stop").hidden = band.state === "paused" || band.state === "offline";
}

function renderState(state: WorkerState): void {
  const view = dashboardView(state);
  lastBand = view.band;
  void showBand();
  el("agents").replaceChildren(
    ...view.agents.map((agent) => {
      const row = document.createElement("li");
      row.dataset.state = agent.state;
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = agent.name;
      const summary = document.createElement("span");
      summary.className = "summary";
      summary.textContent = agentSummary(agent);
      row.append(name, summary);
      return row;
    }),
  );
}

async function renderFlags(): Promise<void> {
  const label = countLabel((await listFlagged().catch(() => [])).length, "flagged page", "flagged pages");
  el("flags").textContent = label;
  el("flags").hidden = label === "";
}

function connectToWorker(): void {
  const port = chrome.runtime.connect({ name: "dashboard" });
  port.onMessage.addListener((message: unknown) => {
    if (typeof message === "object" && message !== null && (message as WorkerState).type === "state") {
      renderState(message as WorkerState);
    }
  });
  port.onDisconnect.addListener(() => {
    lastBand = CHECKING_BAND;
    void showBand();
    setTimeout(connectToWorker, 1_000);
  });
}

// Stop (4.7): the worker halts, aborts every call and detaches; the band then shows paused.
el("stop").addEventListener("click", () => {
  el<HTMLButtonElement>("stop").disabled = true;
  void chrome.runtime
    .sendMessage({ type: "sprout-stop", from: "popup" })
    .catch(() => {})
    .finally(() => {
      el<HTMLButtonElement>("stop").disabled = false;
      void showBand();
    });
});

el("resume").addEventListener("click", () => void clearHalt().then(showBand));
el("dashboard").addEventListener("click", () => void chrome.runtime.openOptionsPage());
el("flags").addEventListener("click", () => void chrome.runtime.openOptionsPage());

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && HALT_KEY in changes) void showBand();
  if (area === "local" && FLAGS_KEY in changes) void renderFlags();
});

connectToWorker();
void showBand();
void renderFlags();
