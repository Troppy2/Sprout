/**
 * The wait_for observer (phase 4, step 4.12): a MutationObserver in Sprout's
 * isolated world (cdp/world.ts) that only bumps a counter and a last-change
 * time. It never returns page text; the worker reads the page itself when the
 * counter moved and the page has been quiet.
 *
 * Mutations of the waiting toast (overlay/toast.ts) and of the agent overlay
 * host (overlay/overlay.ts) are skipped.
 * Heartbeat: every read sets __sproutPing. When the worker stops reading for
 * 2 s (Stop detached it, the worker died), the observer disconnects itself, so
 * cleanup never needs a CDP call that would reattach the debugger.
 */
import { evaluate } from "./world";

export const INSTALL_OBSERVER = `(function () {
  /*sprout:observe-install*/
  var g = globalThis;
  var old = g.__sproutWait;
  if (old) { try { old.obs.disconnect(); clearInterval(old.timer); } catch (e) {} }
  var s = g.__sproutWait = { count: 0, last: Date.now(), obs: null, timer: 0 };
  g.__sproutPing = Date.now();
  var isToast = function (n) {
    return !!n && (n === g.__sproutToast || n === g.__sproutToastGone || n === g.__sproutOverlayHost || n === g.__sproutOverlayGone);
  };
  s.obs = new MutationObserver(function (records) {
    for (var i = 0; i < records.length; i++) {
      var r = records[i];
      if (isToast(r.target)) continue;
      if (r.type === "childList") {
        var nodes = Array.prototype.slice.call(r.addedNodes).concat(Array.prototype.slice.call(r.removedNodes));
        if (nodes.length && nodes.every(isToast)) continue;
      }
      s.count++;
      s.last = Date.now();
      return;
    }
  });
  s.obs.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  s.timer = setInterval(function () {
    if (Date.now() - g.__sproutPing > 2000) { s.obs.disconnect(); clearInterval(s.timer); if (g.__sproutWait === s) g.__sproutWait = null; }
  }, 500);
  return true;
})()`;

const READ = `(function () { /*sprout:observe-read*/ var g = globalThis; g.__sproutPing = Date.now(); var s = g.__sproutWait; return s ? [s.count, Date.now() - s.last] : null; })()`;
const STOP = `(function () { /*sprout:observe-stop*/ var g = globalThis; var s = g.__sproutWait; if (s) { s.obs.disconnect(); clearInterval(s.timer); } g.__sproutWait = null; return true; })()`;

export async function installObserver(tabId: number): Promise<boolean> {
  return (await evaluate<boolean>(tabId, INSTALL_OBSERVER)) === true;
}

/** [mutation count, ms since the last mutation], or null when the observer is gone. */
export async function readObserver(tabId: number): Promise<[number, number] | null> {
  const v = await evaluate<unknown>(tabId, READ);
  return Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number") ? (v as [number, number]) : null;
}

export async function stopObserver(tabId: number): Promise<void> {
  await evaluate(tabId, STOP);
}
