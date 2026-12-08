import { clearHalt, HALT_KEY, readHalt } from "../policy/halt";

const STATUSES = new Set(["connected", "connecting", "disconnected"]);

interface StatusReply {
  status?: string;
  agents?: Array<{ client: string; clientVersion: string }>;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`popup: missing #${id}`);
  return node as T;
}

function render(reply: StatusReply | undefined): void {
  const status = reply?.status && STATUSES.has(reply.status) ? reply.status : "disconnected";
  el("dot").dataset.status = status;
  el("status").textContent = status;
  const agents = reply?.agents ?? [];
  el("agents").replaceChildren(
    ...agents.map((agent) => {
      const row = document.createElement("li");
      row.textContent = `${agent.client} ${agent.clientVersion}`.trim();
      return row;
    }),
  );
  el("no-agents").hidden = agents.length > 0;
}

chrome.runtime.onMessage.addListener((message: unknown, sender) => {
  if (sender.id !== chrome.runtime.id) return;
  if (typeof message === "object" && message !== null && (message as { type?: string }).type === "sprout-status") {
    render(message as StatusReply);
  }
});

el("dashboard").addEventListener("click", () => {
  void chrome.runtime.openOptionsPage();
});

chrome.runtime
  .sendMessage({ type: "sprout-status" })
  .then((reply) => render(reply as StatusReply))
  .catch(() => render({ status: "connecting" }));

/** Halt block: the reason is for the user only (never sent to the model). */
async function renderHalt(): Promise<void> {
  const halt = await readHalt();
  el("halt").hidden = !halt.halted;
  el("halt-reason").textContent = halt.halted ? `Sprout is paused. ${halt.reason ?? ""}`.trim() : "";
}

el("resume").addEventListener("click", () => {
  void clearHalt().then(renderHalt);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && HALT_KEY in changes) void renderHalt();
});

void renderHalt();
