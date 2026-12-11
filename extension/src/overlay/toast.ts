/**
 * The waiting toast (phase 4, step 4.14): while a wait_for is live, a small
 * pill at the bottom center of the page shows the Sprout logo swaying next to
 * "Waiting". The first UI Sprout injects; phase 5.1 reuses this pattern for
 * the glow, the cursor, and the pill.
 *
 * - Injected through Sprout's isolated world (cdp/world.ts): the page cannot
 *   reach its variables.
 * - A closed shadow root; host aria-hidden and pointer-events: none, so the
 *   user's clicks pass through and the AX tree never lists it.
 * - The word "Waiting" is CSS generated content, not a text node: read_page,
 *   get_page_text and the diff never see it.
 * - Removed on every wait_for status and in `finally`. After Stop (debugger
 *   detached) it removes itself when the worker's heartbeat stops (2 s).
 * - A page that deletes the host only loses the toast; the wait goes on.
 */
import { evaluate } from "../cdp/world";
import { BUILD_SVG, parseSvg } from "./svg";
import css from "./toast.css?inline";
import logo from "../../icons/sprout.svg?raw";

export const TOAST_TAG = "sprout-wait";

const HOST_STYLE = "all: initial; position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%); z-index: 2147483647; pointer-events: none;";

export const TOAST_SHOW = `(function (css, logo, hostStyle, tag) {
  /*sprout:toast-show*/
  ${BUILD_SVG}
  var g = globalThis;
  if (g.__sproutToast && g.__sproutToast.isConnected) return true;
  var host = document.createElement(tag);
  host.setAttribute("aria-hidden", "true");
  host.setAttribute("style", hostStyle);
  var root = host.attachShadow({ mode: "closed" });
  var style = document.createElement("style");
  style.textContent = css;
  var pill = document.createElement("div");
  pill.className = "pill";
  var mark = document.createElement("span");
  mark.className = "logo";
  mark.appendChild(svg(logo));
  var label = document.createElement("span");
  label.className = "label";
  pill.appendChild(mark);
  pill.appendChild(label);
  root.appendChild(style);
  root.appendChild(pill);
  (document.body || document.documentElement).appendChild(host);
  g.__sproutToast = host;
  g.__sproutPing = Date.now();
  clearInterval(g.__sproutToastTimer);
  g.__sproutToastTimer = setInterval(function () {
    if (Date.now() - g.__sproutPing > 2000) { host.remove(); g.__sproutToastGone = host; g.__sproutToast = null; clearInterval(g.__sproutToastTimer); }
  }, 500);
  return true;
})(${JSON.stringify(css)}, ${JSON.stringify(parseSvg(logo))}, ${JSON.stringify(HOST_STYLE)}, ${JSON.stringify(TOAST_TAG)})`;

const TOAST_REMOVE = `(function () {
  /*sprout:toast-remove*/
  var g = globalThis;
  clearInterval(g.__sproutToastTimer);
  if (g.__sproutToast) { g.__sproutToastGone = g.__sproutToast; g.__sproutToast.remove(); }
  g.__sproutToast = null;
  return true;
})()`;

export async function showWaitToast(tabId: number): Promise<void> {
  await evaluate(tabId, TOAST_SHOW);
}

export async function removeWaitToast(tabId: number): Promise<void> {
  await evaluate(tabId, TOAST_REMOVE);
}
