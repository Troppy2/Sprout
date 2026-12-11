/**
 * The agent overlay (phase 5): while an agent works in a Sprout tab, the page
 * shows a green inset glow (breathing while a tool runs, steady between calls),
 * the agent cursor labelled with the MCP client's name, and a label-only
 * "Sprout is working" pill. Display only: nothing here changes what a tool does.
 *
 * - Injected through Sprout's isolated world (cdp/world.ts), same as the
 *   waiting toast: the page cannot reach its variables. No new permission.
 * - One closed shadow root on <html> (a transformed <body> cannot pull a
 *   fixed layer out of the viewport). The host's inline style is all
 *   !important, so page CSS like `* { display: none !important }` loses.
 * - Host aria-hidden and every element pointer-events: none: clicks pass
 *   through and the AX tree never lists it. Words are CSS generated content,
 *   so read_page, get_page_text, find and the diff never see them.
 * - State lives on an element inside the shadow root, never on the host, so
 *   the wait_for observer (cdp/observe.ts) is not woken by busy/idle flips.
 * - Cleanup never needs a CDP call: busy decays to idle when the worker stops
 *   pinging, and the whole overlay removes itself after OVERLAY_EXPIRE_MS
 *   without a ping (just after the debugger's idle detach). After Stop the
 *   worker never reattaches just to update it.
 *
 * Deferred to phase 5.6 step 5.6.9 (needs phase 4 logic): moving the cursor
 * from runAction, the "overlay missing" note, the pill's Stop button.
 */
import { attachedTabIds } from "../cdp/attach";
import { evaluate } from "../cdp/world";
import css from "./overlay.css?inline";
import { BUILD_SVG, parseSvg } from "./svg";

export const OVERLAY_TAG = "sprout-overlay";
/** Busy decays to idle this long after the last busy ping. */
export const OVERLAY_BUSY_MS = 3_000;
/** The overlay removes itself this long after the last ping (idle detach is 60 s). */
export const OVERLAY_EXPIRE_MS = 65_000;
/** How often a running tool call re-pings busy (also re-injects after a navigation). */
export const OVERLAY_PING_MS = 1_000;
export const CURSOR_GLIDE_MS = 250;
const LABEL_MAX = 24;

export type OverlayState = "busy" | "idle";

const HOST_STYLE = [
  "all: initial !important",
  "display: block !important",
  "position: fixed !important",
  "inset: 0 !important",
  "width: 100vw !important",
  "height: 100vh !important",
  "margin: 0 !important",
  "padding: 0 !important",
  "border: 0 !important",
  "background: transparent !important",
  "visibility: visible !important",
  "opacity: 1 !important",
  "transform: none !important",
  "filter: none !important",
  "clip-path: none !important",
  "overflow: visible !important",
  "z-index: 2147483647 !important",
  "pointer-events: none !important",
].join("; ");

/** The cursor arrow. Colors come from overlay.css. */
const ARROW = `<svg viewBox="0 0 20 22" xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L1 18 L5.5 13.8 L8.6 20.6 L11.4 19.4 L8.4 12.7 L14.6 12.6 Z"/></svg>`;

/** The pill's sprout: a stem and two leaves that sway from the soil. Colors come from overlay.css. */
const PLANT = `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><g class="sprout"><path class="stem" d="M12 22 C12 18 12 15 12 11"/><path class="leaf leaf-l" d="M12 14 C8.5 14 5.5 11.5 5 8 C8.5 8 11.5 10.5 12 14 Z"/><path class="leaf leaf-r" d="M12 11 C12.5 7 15.5 4 19.5 4 C19 8 16 11 12 11 Z"/></g><path class="soil" d="M6 22 H18"/></svg>`;

const SHOW_BODY = `function (css, hostStyle, tag, arrow, plant, state, label, busyMs, expireMs, auto) {
  ${BUILD_SVG}
  var g = globalThis;
  var o = g.__sproutOverlay;
  var now = Date.now();
  if (!o || !o.host.isConnected) {
    if (o) { clearInterval(o.timer); g.__sproutOverlayGone = o.host; }
    var el = function (cls) { var e = document.createElement("div"); e.className = cls; return e; };
    var host = document.createElement(tag);
    host.setAttribute("aria-hidden", "true");
    host.setAttribute("style", hostStyle);
    var root = host.attachShadow({ mode: "closed" });
    var style = document.createElement("style");
    style.textContent = css;
    var frame = el("frame");
    var glow = el("glow");
    var cursor = el("cursor");
    var arrowEl = el("arrow");
    arrowEl.appendChild(svg(arrow));
    var ripple = el("ripple");
    var tagEl = el("tag");
    cursor.appendChild(arrowEl);
    cursor.appendChild(ripple);
    cursor.appendChild(tagEl);
    frame.appendChild(glow);
    frame.appendChild(cursor);
    var pill = el("pill");
    var plantEl = el("plant");
    plantEl.appendChild(svg(plant));
    pill.appendChild(plantEl);
    frame.appendChild(pill);
    root.appendChild(style);
    root.appendChild(frame);
    document.documentElement.appendChild(host);
    o = { host: host, frame: frame, cursor: cursor, ripple: ripple, tag: tagEl, ping: now, busyUntil: 0, x: -1, y: -1, timer: 0 };
    o.paint = function () {
      var busy = Date.now() < o.busyUntil;
      var t = g.__sproutToast;
      o.frame.classList.toggle("busy", busy);
      o.frame.classList.toggle("idle", !busy);
      o.frame.classList.toggle("toast", !!(t && t.isConnected));
    };
    o.timer = setInterval(function () {
      if (Date.now() - o.ping > expireMs) {
        clearInterval(o.timer);
        o.host.remove();
        g.__sproutOverlayGone = o.host;
        if (g.__sproutOverlay === o) { g.__sproutOverlay = null; g.__sproutOverlayHost = null; }
        return;
      }
      o.paint();
    }, 500);
    g.__sproutOverlay = o;
    g.__sproutOverlayHost = host;
  }
  o.ping = now;
  o.busyUntil = state === "busy" ? now + busyMs : 0;
  o.tag.setAttribute("data-label", label);
  o.frame.classList.toggle("auto", !!auto);
  o.paint();
  return true;
}`;

/** The injected show/ping script. Every value goes in through JSON, never spliced into code. */
export function overlayScript(state: OverlayState, label: string, auto = false): string {
  const args = [css, HOST_STYLE, OVERLAY_TAG, parseSvg(ARROW), parseSvg(PLANT), state, label, OVERLAY_BUSY_MS, OVERLAY_EXPIRE_MS, auto].map((v) => JSON.stringify(v));
  return `(${SHOW_BODY.replace("{", `{\n  /*sprout:overlay-show*/ /*state:${state}*/`)})(${args.join(", ")})`;
}

const CURSOR_BODY = `function (x, y, click, glideMs) {
  var g = globalThis;
  var o = g.__sproutOverlay;
  if (!o || !o.host.isConnected) return false;
  var reduce = false;
  try { reduce = matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) {}
  var to = "translate(" + x + "px, " + y + "px)";
  var from = o.x < 0 ? to : "translate(" + o.x + "px, " + o.y + "px)";
  o.cursor.classList.add("placed");
  try { o.cursor.animate([{ transform: from }, { transform: to }], { duration: reduce ? 0 : glideMs, easing: "ease-out", fill: "forwards" }); } catch (e) {}
  o.x = x;
  o.y = y;
  if (click) {
    try { o.ripple.animate([{ transform: "scale(0.4)", opacity: 1 }, { transform: "scale(1.6)", opacity: 0 }], { duration: reduce ? 0 : 400, easing: "ease-out" }); } catch (e) {}
  }
  return true;
}`;

/** Glide the cursor to viewport CSS pixels (x, y); pulse on click. False when the overlay is missing. */
export function cursorScript(x: number, y: number, click: boolean): string {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("cursor coordinates must be finite numbers");
  const round = (n: number) => Math.round(n * 10) / 10;
  return `(${CURSOR_BODY.replace("{", "{\n  /*sprout:overlay-cursor*/")})(${round(x)}, ${round(y)}, ${click ? "true" : "false"}, ${CURSOR_GLIDE_MS})`;
}

const HIDE = `(function () {
  /*sprout:overlay-hide*/
  var g = globalThis;
  var o = g.__sproutOverlay;
  if (o) { clearInterval(o.timer); o.host.remove(); g.__sproutOverlayGone = o.host; }
  g.__sproutOverlay = null;
  g.__sproutOverlayHost = null;
  return true;
})()`;

/** The cursor label: the MCP client's name, control characters stripped, capped. */
export function overlayLabel(client: string | undefined): string {
  // eslint-disable-next-line no-control-regex
  const clean = String(client ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, LABEL_MAX);
  return clean || "Sprout";
}

/** The tab a tool call acts on, when its args name one. */
export function overlayTabId(args: unknown): number | undefined {
  if (typeof args !== "object" || args === null) return undefined;
  const tabId = (args as { tabId?: unknown }).tabId;
  return typeof tabId === "number" && Number.isInteger(tabId) ? tabId : undefined;
}

const isAttached = (tabId: number) => attachedTabIds().includes(tabId);

export async function showOverlay(tabId: number, label: string, state: OverlayState, auto = false): Promise<void> {
  await evaluate(tabId, overlayScript(state, label, auto));
}

/** For phase 5.6.9 (runAction). False when the overlay is not on the page. */
export async function moveCursor(tabId: number, x: number, y: number, click: boolean): Promise<boolean> {
  return (await evaluate<boolean>(tabId, cursorScript(x, y, click))) === true;
}

/** Removes the overlay now. Only on attached tabs: never attach just to clean up. */
export async function hideOverlay(tabId: number): Promise<void> {
  if (!isAttached(tabId)) return;
  await evaluate(tabId, HIDE).catch(() => {});
}

/**
 * Wraps one tool call. Shows busy while it runs (re-pinged so a navigation
 * re-injects), idle when it ends. Never delays, fails, or changes the call:
 * every overlay error is swallowed. Only touches a tab that is already
 * attached and only while the call is not aborted, so Stop is never undone.
 */
export async function withOverlay<T>(
  tabId: number | undefined,
  label: string,
  signal: AbortSignal | undefined,
  run: () => Promise<T>,
  auto = false,
): Promise<T> {
  if (tabId === undefined) return run();
  const id = tabId;
  const live = () => !signal?.aborted && isAttached(id);
  const show = (state: OverlayState) => {
    if (live()) void showOverlay(id, label, state, auto).catch(() => {});
  };
  show("busy");
  const timer = setInterval(() => show("busy"), OVERLAY_PING_MS);
  try {
    return await run();
  } finally {
    clearInterval(timer);
    show("idle");
  }
}
