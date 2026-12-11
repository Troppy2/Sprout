/**
 * The approve window: an extension page the gate opens with
 * chrome.windows.create({ url: "approve/approve.html?origin=...&need=look|act|move|scan|submit|echo|login&...", type: "popup" }).
 *
 * It is the ONLY place a grant is raised, a pinned move is allowed, or a
 * flagged page is continued. A web page cannot draw it or click it: it is a
 * separate window on a chrome-extension:// URL. Read every query value as
 * untrusted text (textContent, never innerHTML), because `detail` can hold
 * text from the page.
 */
import { setTier } from "../policy/grants";
import { clearScanHalt } from "../policy/halt";
import { acceptMove } from "../policy/taint";
import { RULES } from "../security/scan";
import { setScanDecision } from "../security/scan-cache";
import { confirmCopy, parseApproval } from "./parse";

/** policy/confirm.ts ANSWER_MESSAGE. Not imported: that module registers worker listeners. */
const ANSWER_MESSAGE = "sprout-confirm-answer";

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`approve: missing #${id}`);
  return node as T;
}

const show = (id: string, text?: string) => {
  const node = el(id);
  if (text !== undefined) node.textContent = text;
  node.hidden = false;
};

const request = parseApproval(location.search);

if (!request) {
  el("origin").textContent = "This request is not valid. Close this window.";
  for (const id of ["allow-look", "allow-act", "allow-once"]) el<HTMLButtonElement>(id).disabled = true;
  el("deny").addEventListener("click", () => window.close());
} else {
  el("origin").textContent = request.origin;
  if (request.detail) show("detail", request.detail);

  if (request.need === "submit" || request.need === "echo" || request.need === "login") {
    // One-off confirm: nothing is stored here. The worker waiting on this id acts once.
    const copy = confirmCopy(request);
    document.title = `Sprout: ${copy.title.toLowerCase()}`;
    el("title").textContent = copy.title;
    el("lead").textContent = copy.lead;
    // echo and login name the origin and detail inside the lead sentence.
    if (request.need !== "submit") {
      el("origin").hidden = true;
      el("detail").hidden = true;
    } else {
      el("detail").hidden = true;
    }
    el("tiers").hidden = true;
    el("allow-look").hidden = true;
    show("allow-once", "Allow once");
    el("hint").textContent =
      request.need === "login"
        ? "Allow: agents may fill this login on this site from now on. The password never reaches the agent. Delete it on the dashboard any time."
        : "Allow once covers this one action. The agent asks again next time.";
    const answer = (allow: boolean) => async () => {
      await chrome.runtime.sendMessage({ type: ANSWER_MESSAGE, id: request.id, allow }).catch(() => {});
      window.close();
    };
    el("allow-once").addEventListener("click", answer(true));
    el("deny").addEventListener("click", answer(false));
  } else if (request.need === "move") {
    document.title = "Sprout: confirm a new site";
    el("title").textContent = "Confirm a new site";
    el("lead").textContent = `An AI agent read ${request.from === "unknown" ? "a page" : request.from} and now wants to open`;
    el("tiers").hidden = true;
    el("allow-look").hidden = true;
    show("allow-once", "Allow once");
    el("allow-once").addEventListener("click", async () => {
      await acceptMove(request.agent ?? "", request.origin);
      window.close();
    });
    el("deny").addEventListener("click", () => window.close());
  } else if (request.need === "scan") {
    document.title = "Sprout: page flagged";
    el("title").textContent = "This page has signs of instructions aimed at AI agents";
    el("lead").textContent = "Sprout paused every agent before it read";
    // Rubric text only: the page cannot choose what this window says.
    const reasons = RULES.filter((r) => request.rules?.includes(r.id)).map((r) => r.explain);
    if (reasons.length) show("detail", reasons.join(" "));
    el("tiers").hidden = true;
    el("allow-look").hidden = true;
    show("allow-once", "Continue on this page");
    el("deny").textContent = "Leave";
    el("hint").textContent =
      "Continue: the agent reads this version of the page with the flagged parts removed. Leave: agents may not read it. Listed on the dashboard under Flagged pages.";
    el("allow-once").addEventListener("click", async () => {
      await setScanDecision(request.key!, "continue");
      await clearScanHalt(request.key!);
      window.close();
    });
    el("deny").addEventListener("click", async () => {
      await setScanDecision(request.key!, "leave");
      await clearScanHalt(request.key!);
      window.close();
    });
  } else {
    el("need").textContent = request.need === "act" ? "act on" : "look at";
    el("allow-act").hidden = request.need !== "act";
    const allow = (tier: "look" | "act") => async () => {
      await setTier(request.origin, tier);
      window.close();
    };
    el("allow-look").addEventListener("click", allow("look"));
    el("allow-act").addEventListener("click", allow("act"));
    el("deny").addEventListener("click", () => window.close());
  }
}
