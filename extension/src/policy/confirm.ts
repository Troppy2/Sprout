/**
 * One-off confirms in the approve window: a submit-like action (4.6), text
 * the agent carries from a page into an action (4.10), and the first use of a
 * saved login (4.11). Unlike grants, nothing is stored: the window answers
 * this one prompt by message, and the worker acts once.
 *
 * The answer must come from Sprout's own extension page (lib/own-page.ts: our
 * id, and our own extension URL when sent from a tab), with the random id of
 * this prompt. A web page
 * cannot draw or click the window: it is a separate chrome-extension:// popup.
 */
import { isOwnPage } from "../lib/own-page";
import { readAutoMode } from "../lib/settings";
import { DeclinedError } from "./gate";

export type ConfirmNeed = "submit" | "echo" | "login";
export type ConfirmAnswer = "allow" | "deny" | "timeout";

export const ANSWER_MESSAGE = "sprout-confirm-answer";

interface Pending {
  windowId?: number;
  settle: (answer: ConfirmAnswer) => void;
}

const pending = new Map<string, Pending>();

chrome.runtime.onMessage.addListener((message: unknown, sender) => {
  if (!isOwnPage(sender)) return false;
  const m = message as { type?: unknown; id?: unknown; allow?: unknown };
  if (m?.type !== ANSWER_MESSAGE || typeof m.id !== "string") return false;
  pending.get(m.id)?.settle(m.allow === true ? "allow" : "deny");
  return false;
});

chrome.windows?.onRemoved.addListener((windowId) => {
  for (const p of pending.values()) if (p.windowId === windowId) p.settle("deny");
});

/**
 * Opens approve.html?need=<need>&id=<uuid>&origin=...&detail=... and waits for
 * Allow / Deny, the window closing (deny), or `deadline` (timeout, window closed).
 */
export function askUser(need: ConfirmNeed, params: { origin: string; detail?: string } & Record<string, string | undefined>, deadline: number): Promise<ConfirmAnswer> {
  const id = crypto.randomUUID();
  return new Promise<ConfirmAnswer>((resolve) => {
    let done = false;
    const entry: Pending = {
      settle: (answer) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        pending.delete(id);
        if (entry.windowId !== undefined) void chrome.windows.remove(entry.windowId).catch(() => {});
        resolve(answer);
      },
    };
    pending.set(id, entry);
    const timer = setTimeout(() => entry.settle("timeout"), Math.max(0, deadline - Date.now()));
    const query: Record<string, string> = { need, id };
    for (const [k, v] of Object.entries(params)) if (v !== undefined) query[k] = v;
    chrome.windows
      .create({ url: `approve/approve.html?${new URLSearchParams(query).toString()}`, type: "popup", width: 440, height: 380, focused: true })
      .then((win) => {
        entry.windowId = win?.id;
        if (done && win?.id !== undefined) void chrome.windows.remove(win.id).catch(() => {});
      })
      .catch(() => entry.settle("deny"));
  });
}

/** The confirm window was not answered in time. The model must wait for the user. */
export class NeedsConfirmError extends Error {
  readonly code = "needs_confirm";
  constructor(what: string) {
    super(`Sprout asked the user to confirm ${what}, and the user has not answered in time (the window was closed). Tell the user, and retry only when they say so.`);
  }
}

/** askUser, then throw unless the user allowed. */
export async function confirmOrThrow(
  need: ConfirmNeed,
  params: { origin: string; detail?: string } & Record<string, string | undefined>,
  what: string,
  deadline: number,
): Promise<void> {
  if (await readAutoMode()) return;
  const answer = await askUser(need, params, deadline);
  if (answer === "allow") return;
  if (answer === "deny") throw new DeclinedError(what);
  throw new NeedsConfirmError(what);
}
