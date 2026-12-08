/**
 * The halt flag (INV-6). When set, every tool call fails with the same generic
 * message and leaks nothing about the page. Lives in chrome.storage.session so
 * it survives a worker restart, and only extension pages can clear it.
 *
 * Set by: Stop (stop.ts), the sensitive-field check in phase 4, the user.
 * Cleared by: the Resume button in the popup. Never by a tool or a bridge frame.
 */

export const HALT_KEY = "halted";

/** Exact text every tool returns while halted. Do not add the reason: it can leak page info. */
export const HALTED_MESSAGE = "Sprout is paused, waiting for the user. Do not retry until the user says to continue.";

export interface HaltState {
  halted: boolean;
  /** Shown to the USER in the popup only, never returned to the model. */
  reason?: string;
  since?: number;
  /** Set by a flagged-page halt: the scan key whose prompt may lift it. */
  scanKey?: string;
}

/** Reads the flag. A storage error or a malformed value reads as halted (fail closed). */
export async function readHalt(): Promise<HaltState> {
  let raw: unknown;
  try {
    raw = (await chrome.storage.session.get(HALT_KEY))[HALT_KEY];
  } catch {
    return { halted: true, reason: "Could not read the halt flag" };
  }
  if (raw === undefined) return { halted: false };
  // Anything we did not write ourselves counts as halted (fail closed).
  if (!raw || typeof raw !== "object" || (raw as HaltState).halted !== true) {
    return { halted: true, reason: "Halt flag unreadable" };
  }
  const s = raw as HaltState;
  return {
    halted: true,
    reason: typeof s.reason === "string" ? s.reason : undefined,
    since: s.since,
    scanKey: typeof s.scanKey === "string" ? s.scanKey : undefined,
  };
}

/** Halts every tool. `scanKey` marks a flagged-page halt that its own prompt may lift. */
export async function setHalt(reason: string, scanKey?: string): Promise<void> {
  const state: HaltState = { halted: true, reason, since: Date.now(), ...(scanKey ? { scanKey } : {}) };
  await chrome.storage.session.set({ [HALT_KEY]: state });
}

/** Popup and dashboard Resume only. */
export async function clearHalt(): Promise<void> {
  await chrome.storage.session.remove(HALT_KEY);
}

/** Lifts only the halt THIS flagged page's prompt caused; a Stop press or another page's flag stays. */
export async function clearScanHalt(key: string): Promise<void> {
  const halt = await readHalt();
  if (halt.halted && halt.scanKey === key) await clearHalt();
}

/** Throws HALTED_MESSAGE when halted. The gate calls this first. */
export async function assertNotHalted(): Promise<void> {
  if ((await readHalt()).halted) throw new Error(HALTED_MESSAGE);
}
