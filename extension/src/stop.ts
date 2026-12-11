/**
 * Stop: the browser-level kill switch (SEC-035, INV-6). Phase 4, step 4.7.
 *
 * Wired to: the popup Stop button and the dashboard "Stop all agents" button
 * (a `sprout-stop` message from an extension page, background.ts), and the
 * keyboard shortcut (manifest "commands", Alt+Shift+S, below). Stop stops
 * every agent, not just one.
 */
import { attachedTabIds, detach } from "./cdp/attach";
import { abortAll } from "./inflight";
import { HALTED_MESSAGE, setHalt } from "./policy/halt";

/**
 * In this order, and keep going if a step throws:
 * 1. setHalt   <- FIRST, so a crash below still leaves Sprout halted
 * 2. reject every in-flight tool call with HALTED_MESSAGE (inflight.ts)
 * 3. detach the debugger from every attached tab (the banner goes away)
 * 4. tell the popup and dashboard (ignore "no receiver")
 */
export async function stopAll(reason: string): Promise<void> {
  try {
    await setHalt(`Stopped by the user (${reason})`);
  } catch (error) {
    console.error("sprout: stop could not set the halt flag", error);
  }

  try {
    abortAll(HALTED_MESSAGE);
  } catch (error) {
    console.error("sprout: stop could not reject in-flight calls", error);
  }

  try {
    // Chrome's own list too: after a worker restart our memory is empty but tabs stay attached.
    const ours = attachedTabIds();
    const chromes = await chrome.debugger
      .getTargets()
      .then((targets) => targets.filter((t) => t.attached && typeof t.tabId === "number").map((t) => t.tabId as number))
      .catch(() => [] as number[]);
    await Promise.allSettled([...new Set([...ours, ...chromes])].map((tabId) => detach(tabId)));
  } catch (error) {
    console.error("sprout: stop could not detach", error);
  }

  try {
    await chrome.runtime.sendMessage({ type: "sprout-stopped" });
  } catch {
    // No popup or dashboard open.
  }
}

// Top level, so the shortcut wakes a sleeping worker.
chrome.commands?.onCommand.addListener((command) => {
  if (command === "sprout-stop") void stopAll("Alt+Shift+S");
});
