/**
 * computer {tabId, action, ...}: the agent's mouse, keyboard and eyes.
 *
 *   screenshot                         look   capture -> cover sensitive fields (4.9)
 *   wait {duration}                    look   250 ms ticks, Stop-aware (4.13)
 *   left_click | double_click | right_click {ref | coordinate}         act
 *   scroll {scroll_direction, scroll_amount?, ref | coordinate?}       act
 *   type {text, ref | coordinate?}     act    clicks the target first, else the focused field
 *   key {text, ref?}                   act    "Enter", "ctrl+a", "Tab Enter"
 *
 * runAction is the ONLY caller of cdp/input.ts besides fill_credential (INV-3).
 * Its order, cheapest refusal first:
 *   read the page (scan: a dangerous page halts) -> resolve the target
 *   (covered? refuse) -> sensitive field? halt (4.5) -> submit-like? confirm
 *   (4.6) -> text from the page? confirm (4.10) -> halted or stopped since? ->
 *   act -> settle -> read again -> diff (4.8), wrapped as page content.
 */
import { send, waitForEvent } from "../cdp/attach";
import { assertInViewport, toViewport, type Point } from "../cdp/coords";
import { diffMaps, diffText, renderDiff } from "../cdp/diff";
import { guardSettled, takeBlockDetail } from "../cdp/guard";
import { click, insertText, pressKey, wheel } from "../cdp/input";
import { describeTarget, targetForPoint, targetForRef, type TargetInfo } from "../cdp/target";
import { evaluate } from "../cdp/world";
import { throwIfAborted } from "../inflight";
import { CURSOR_GLIDE_MS, moveCursor } from "../overlay/overlay";
import { DEFAULT_CONTEXT, requireSproutTab, type ToolContext } from "../lib/group";
import { ensureVerified } from "../lib/navigation";
import { assertPageAttachable } from "../lib/page";
import { assertUrlAllowed } from "../lib/settings";
import { confirmOrThrow } from "../policy/confirm";
import { echoedFrom } from "../policy/echo";
import { callDeadline } from "../policy/gate";
import { originKey } from "../policy/grants";
import { assertNotHalted, HALTED_MESSAGE, setHalt } from "../policy/halt";
import { isSubmitKey, isSubmitLike } from "../policy/submit";
import { coverBoxes, flaggedIds, sensitiveBoxes } from "../security/blur";
import { classifyField } from "../security/sensitive";
import { rememberAfter } from "../policy/wait-cursor";
import { requireString, requireTabId } from "./args";
import { finish, readForAgent } from "./reading";

/** Downscaled screenshots keep the payload small; the scale factor maps clicks back. */
const MAX_WIDTH = 1280;
const JPEG_QUALITY = 70;
/** One scroll tick in CSS pixels. */
const SCROLL_TICK = 100;
const MAX_SCROLL_TICKS = 10;
/** Longest wait for a page load an action started. */
const ACTION_LOAD_MS = 10_000;
/** computer wait: longest duration and tick (Stop is checked every tick). */
export const MAX_WAIT_S = 10;
export const WAIT_TICK_MS = 250;

/** How long to watch for a navigation after an action. Tests set it to 0 (tests/helpers/test-env.ts). */
let settleMs: number = (globalThis as { __SPROUT_SETTLE_MS?: number }).__SPROUT_SETTLE_MS ?? 300;
/** Tests only. */
export function setSettleMs(ms: number): void {
  settleMs = ms;
}

export const CLICK_ACTIONS = new Set(["left_click", "double_click", "right_click"]);
export const ACT_ACTIONS = new Set([...CLICK_ACTIONS, "scroll", "type", "key"]);
export const ACTIONS = new Set([...ACT_ACTIONS, "screenshot", "wait"]);

interface Viewport {
  pageX?: number;
  pageY?: number;
  clientWidth: number;
  clientHeight: number;
}

/** `css*` fields are CSS pixels. The deprecated unprefixed `visualViewport` is device pixels. */
interface LayoutMetrics {
  cssVisualViewport?: Viewport;
  cssLayoutViewport?: Viewport;
  visualViewport?: Viewport;
}

export interface ScreenshotResult {
  image: string;
  mimeType: "image/jpeg";
  width: number;
  height: number;
  /** Image pixels per CSS pixel, never above 1. CSS x = image x / scale. */
  scale: number;
  /** How many sensitive areas were painted over. */
  covered?: number;
}

/**
 * Device pixels per CSS pixel, read from the layout metrics rather than from
 * the page (`window.devicePixelRatio` is page-controlled). Falls back to 1.
 */
function devicePixelRatio(css: Viewport, device: Viewport | undefined): number {
  if (!device?.clientWidth) return 1;
  const ratio = device.clientWidth / css.clientWidth;
  return Number.isFinite(ratio) && ratio >= 0.5 && ratio <= 8 ? ratio : 1;
}

interface ViewportInfo {
  viewport: Viewport;
  metrics: LayoutMetrics;
  width: number;
  height: number;
  /** Image pixels per CSS pixel of a screenshot taken now. */
  scale: number;
}

async function viewportOf(tabId: number): Promise<ViewportInfo> {
  const metrics = await send<LayoutMetrics>(tabId, "Page.getLayoutMetrics");
  const viewport = metrics.cssVisualViewport ?? metrics.cssLayoutViewport;
  if (!viewport || !viewport.clientWidth || !viewport.clientHeight) {
    throw new Error(`Could not read the viewport size of tab ${tabId}.`);
  }
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  return { viewport, metrics, width, height, scale: Math.min(1, MAX_WIDTH / width) };
}

/**
 * The CSS viewport size of each tab's last screenshot. Screenshot coordinates
 * only mean something at that size: after a resize the page reflows and the
 * scale changes, so an old coordinate lands on some other element (BB-074).
 */
const shotSize = new Map<number, { width: number; height: number }>();

/** Group, attachable, URL policy, verified load: the same preamble every page tool runs. */
async function preamble(tabId: number, ctx: ToolContext): Promise<string> {
  const tab = await requireSproutTab(tabId, ctx.agentKey);
  assertPageAttachable(tab);
  if (tab.url) {
    // A page can redirect itself into a blocked destination after the load event.
    await assertUrlAllowed(tab.url);
    // And it can move while the debugger was detached; load it again under the guard if so.
    await ensureVerified(tabId, tab.url, ctx.agentKey);
  }
  return originKey(tab.url ?? "") ?? "about:blank";
}

export async function computer(args: unknown, ctx: ToolContext = DEFAULT_CONTEXT): Promise<ScreenshotResult | string> {
  const tabId = requireTabId(args);
  const action = requireString(args, "action");
  if (!ACTIONS.has(action)) {
    throw new Error(`Unsupported computer action "${action}". Use one of: ${[...ACTIONS].join(", ")}.`);
  }
  if (action === "screenshot") return screenshot(tabId, ctx);
  if (action === "wait") return waitFor(args, ctx);
  return runAction(tabId, action, args, ctx);
}

// ---------------------------------------------------------------- screenshot

/**
 * The page goes through the read pipeline first (SEC-071): a page the user
 * chose to Leave after a scan flag cannot be screenshotted either, and a
 * dangerous page halts before any pixel leaves. Every sensitive field is
 * painted over before the image leaves the extension (4.9).
 */
async function screenshot(tabId: number, ctx: ToolContext): Promise<ScreenshotResult> {
  await preamble(tabId, ctx);
  const read = await readForAgent({ tabId }, ctx);

  const { viewport, metrics, width, height, scale } = await viewportOf(tabId);
  // Chrome multiplies clip.scale by the device pixel ratio, so divide it back
  // out or a HiDPI display returns twice the pixels (BB-030).
  const clipScale = scale / devicePixelRatio(viewport, metrics.visualViewport);
  // Whatever the read stripped is painted over too: a suspicious page, a
  // dangerous one after Continue, or any flagged page in auto mode. None of
  // those ask the user again before this image leaves.
  const flagged = read.scan.verdict === "no-signs" ? [] : flaggedIds(read.scan);
  const boxes = await sensitiveBoxes(tabId, read, flagged);

  const shot = await send<{ data: string }>(tabId, "Page.captureScreenshot", {
    format: "jpeg",
    quality: JPEG_QUALITY,
    captureBeyondViewport: false,
    clip: { x: viewport.pageX ?? 0, y: viewport.pageY ?? 0, width, height, scale: clipScale },
  });

  if (!shot?.data) {
    throw new Error(`Chrome returned no screenshot data for tab ${tabId}.`);
  }

  // A screenshot is page content: pin the origin like any read.
  await finish(read, "", ctx);
  shotSize.set(tabId, { width, height });
  return {
    image: boxes.length ? await coverBoxes(shot.data, boxes, scale) : shot.data,
    mimeType: "image/jpeg",
    width: Math.round(width * scale),
    height: Math.round(height * scale),
    scale: Number(scale.toFixed(4)),
    ...(boxes.length ? { covered: boxes.length } : {}),
  };
}

// ---------------------------------------------------------------- wait (4.13)

/** Sleeps in WAIT_TICK_MS ticks; every tick checks the halt flag and Stop. */
async function waitFor(args: unknown, ctx: ToolContext): Promise<string> {
  const raw = (args as Record<string, unknown>).duration;
  const duration = raw === undefined ? 1 : raw;
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0 || duration > MAX_WAIT_S) {
    throw new Error(`duration must be a number of seconds from 0 to ${MAX_WAIT_S}.`);
  }
  const tabId = requireTabId(args);
  await requireSproutTab(tabId, ctx.agentKey);
  const end = Date.now() + duration * 1000;
  while (Date.now() < end) {
    await assertNotHalted();
    throwIfAborted(ctx.signal);
    await sleep(Math.min(WAIT_TICK_MS, end - Date.now()), ctx.signal);
  }
  await assertNotHalted();
  throwIfAborted(ctx.signal);
  return `Waited ${duration}s.`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, Math.max(0, ms));
    signal?.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
  });
}

// ---------------------------------------------------------------- actions

function optionalRef(args: unknown): string | undefined {
  const v = (args as Record<string, unknown>).ref;
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !/^ref_\d+$/.test(v)) throw new Error('ref looks like "ref_12".');
  return v;
}

function optionalCoordinate(args: unknown): Point | undefined {
  const v = (args as Record<string, unknown>).coordinate;
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => typeof n === "number" && Number.isFinite(n))) {
    throw new Error("coordinate is [x, y] in screenshot pixels.");
  }
  return { x: v[0], y: v[1] };
}

/** ref or coordinate (screenshot pixels) -> a verified target. */
async function resolveTarget(tabId: number, ref: string | undefined, coordinate: Point | undefined): Promise<TargetInfo> {
  if (ref) return targetForRef(tabId, ref);
  const vp = await viewportOf(tabId);
  const shot = shotSize.get(tabId);
  if (shot && (shot.width !== vp.width || shot.height !== vp.height)) {
    throw new Error(
      `The window was resized since your last screenshot (${shot.width}x${shot.height} -> ${vp.width}x${vp.height} CSS px), so its coordinates point at the wrong places now. Take a new screenshot, or use a ref from read_page or find (refs are measured at click time).`,
    );
  }
  const css = toViewport(coordinate!, vp.scale);
  assertInViewport(css, vp.width, vp.height);
  return targetForPoint(tabId, css);
}

/** The element that has focus, or null (nothing, or the body). */
const ACTIVE = `(function () { /*sprout:active*/ var a = document.activeElement; return a && a !== document.body && a !== document.documentElement ? a : null; })()`;

async function focusedTarget(tabId: number): Promise<TargetInfo | null> {
  const objectId = await evaluate<string | undefined>(tabId, ACTIVE, { returnObject: true });
  if (!objectId) return null;
  const { node } = await send<{ node: { backendNodeId?: number } }>(tabId, "DOM.describeNode", { objectId });
  return typeof node?.backendNodeId === "number" ? describeTarget(tabId, node.backendNodeId) : null;
}

const isField = (t: TargetInfo) => t.tag === "input" || t.tag === "textarea" || t.tag === "select" || t.editable === true;

/** 4.5: a password, one-time code or card field halts every agent. Only fill_credential may write a password. */
async function haltIfSensitive(t: TargetInfo | null, origin: string): Promise<void> {
  if (!t || !isField(t)) return;
  if (!classifyField({ tag: t.tag, inputType: t.inputType, autocomplete: t.autocomplete, name: t.name, id: t.id, label: t.label })) return;
  await setHalt(`Sensitive field on ${origin}`);
  throw new Error(HALTED_MESSAGE);
}

/**
 * Watches for a main-frame navigation the action starts, and for tabs it opens
 * (a target=_blank link, window.open). Those open outside the Sprout group, where
 * Sprout cannot see or act, so the agent is told (BB-077).
 */
function watchNavigation(tabId: number): { settled: () => Promise<boolean>; openedUrls: () => string[] } {
  let started = false;
  const opened: string[] = [];
  const onEvent = (source: chrome.debugger.Debuggee, method: string, params?: object) => {
    if (source.tabId !== tabId) return;
    const p = params as { frame?: { parentId?: string }; frameId?: string } | undefined;
    if (method === "Page.frameRequestedNavigation" || method === "Page.frameStartedNavigating") started = true;
    if (method === "Page.frameNavigated" && !p?.frame?.parentId) started = true;
  };
  const onCreated = (tab: chrome.tabs.Tab) => {
    if (tab.openerTabId === tabId) opened.push(tab.pendingUrl || tab.url || "");
  };
  chrome.debugger.onEvent.addListener(onEvent);
  chrome.tabs.onCreated.addListener(onCreated);
  return {
    openedUrls: () => [...opened],
    settled: async () => {
      try {
        if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs));
        if (!started) return false;
        const load = waitForEvent(tabId, ["Page.loadEventFired", "Page.navigatedWithinDocument"], ACTION_LOAD_MS);
        await load.promise.catch(() => {});
        load.cancel();
        return true;
      } finally {
        chrome.debugger.onEvent.removeListener(onEvent);
        chrome.tabs.onCreated.removeListener(onCreated);
      }
    },
  };
}

/**
 * 5.6.9: glide the agent cursor to where the input is about to land (pulse on
 * a click), and give the glide time to play. Display only: a missing or broken
 * overlay never delays or stops the action. Runs after every check, so a
 * refused action never moves the cursor.
 */
async function showCursor(tabId: number, at: Point, pulse: boolean, signal?: AbortSignal): Promise<void> {
  const moved = await moveCursor(tabId, at.x, at.y, pulse).catch(() => false);
  // settleMs is 0 in tests: no point waiting for an animation nobody sees.
  if (moved && settleMs > 0) await sleep(CURSOR_GLIDE_MS, signal);
  // The user may have pressed Stop during the glide.
  await assertNotHalted();
  throwIfAborted(signal);
}

const quote = (s: string) => JSON.stringify(s);
const describe = (t: TargetInfo) => `${t.tag}${t.inputType ? `[type=${t.inputType}]` : ""} ${quote(t.label)}`;

async function runAction(tabId: number, action: string, args: unknown, ctx: ToolContext): Promise<string> {
  const origin = await preamble(tabId, ctx);
  const deadline = ctx.deadline ?? callDeadline();
  const ref = optionalRef(args);
  const coordinate = optionalCoordinate(args);
  if (ref && coordinate) throw new Error("Give exactly one of ref or coordinate.");
  if (CLICK_ACTIONS.has(action) && !ref && !coordinate) throw new Error("Give exactly one of ref or coordinate.");
  if (action === "key" && coordinate) throw new Error("key takes a ref (or acts on the focused element), not a coordinate.");
  const text = action === "type" || action === "key" ? requireString(args, "text") : "";

  // Page content first: a dangerous page halts here, before anything is touched.
  const before = await readForAgent({ tabId }, ctx);
  await send(tabId, "Page.enable");

  let target: TargetInfo | null = null;
  if (ref || coordinate) target = await resolveTarget(tabId, ref, coordinate);
  else if (action === "type" || action === "key") target = await focusedTarget(tabId);

  const name = ref ?? (target ? "the element at that point" : "the page");
  let did: string;

  // ---- checks, before any input
  if (action !== "scroll") await haltIfSensitive(target, origin);
  if (CLICK_ACTIONS.has(action) && target && isSubmitLike(target)) {
    await confirmOrThrow("submit", { origin, detail: target.label }, `the submit-like click on "${target.label}"`, deadline);
  }
  // No target (nothing focused) still goes through isSubmitKey: Enter/Space then asks (SEC-072).
  if (action === "key" && isSubmitKey(text, target)) {
    await confirmOrThrow("submit", { origin, detail: `${text} in ${target ? target.label || target.tag : "the page"}` }, `pressing ${text} (it may submit a form)`, deadline);
  }
  if (action === "type") {
    if (!target) throw new Error("Nothing is focused. Pass the ref of the field to type into.");
    const echo = await echoedFrom(ctx.agentKey, text);
    if (echo) await confirmOrThrow("echo", { origin: echo.origin, detail: echo.excerpt }, "typing text that came from a web page", deadline);
  }
  // The user may have pressed Stop while a confirm window was open.
  await assertNotHalted();
  throwIfAborted(ctx.signal);

  // ---- act
  const nav = watchNavigation(tabId);
  switch (action) {
    case "left_click":
    case "right_click":
    case "double_click":
      await showCursor(tabId, target!.point, true, ctx.signal);
      await click(tabId, target!.point, action === "right_click" ? "right" : "left", action === "double_click" ? 2 : 1);
      did = `${action === "double_click" ? "Double-clicked" : action === "right_click" ? "Right-clicked" : "Clicked"} ${name}`;
      break;
    case "scroll": {
      const dir = requireString(args, "scroll_direction");
      const rawAmount = (args as Record<string, unknown>).scroll_amount ?? 3;
      if (typeof rawAmount !== "number" || !Number.isInteger(rawAmount) || rawAmount < 1 || rawAmount > MAX_SCROLL_TICKS) {
        throw new Error(`scroll_amount is a whole number from 1 to ${MAX_SCROLL_TICKS}.`);
      }
      const delta = rawAmount * SCROLL_TICK;
      const d: Record<string, [number, number]> = { up: [0, -delta], down: [0, delta], left: [-delta, 0], right: [delta, 0] };
      if (!d[dir]) throw new Error('scroll_direction is "up", "down", "left" or "right".');
      let at = target?.point;
      if (!at) {
        const vp = await viewportOf(tabId);
        at = { x: vp.width / 2, y: vp.height / 2 };
      }
      await showCursor(tabId, at, false, ctx.signal);
      await wheel(tabId, at, d[dir][0], d[dir][1]);
      did = `Scrolled ${dir} ${rawAmount}`;
      break;
    }
    case "type": {
      if (ref || coordinate) {
        await showCursor(tabId, target!.point, true, ctx.signal);
        await click(tabId, target!.point, "left", 1);
        // The field that has focus now is what receives the text: check it again
        // (a field can turn into a password field on focus).
        const now = await focusedTarget(tabId);
        await haltIfSensitive(now, origin);
        if (!now) throw new Error(`${name} did not take focus. Click it first, or pick the field's own ref.`);
      }
      await assertNotHalted();
      throwIfAborted(ctx.signal);
      await insertText(tabId, text);
      did = `Typed into ${ref ?? "the focused field"}`;
      break;
    }
    case "key":
      if (ref) await showCursor(tabId, target!.point, false, ctx.signal);
      if (ref) await send(tabId, "DOM.focus", { backendNodeId: target!.backendDOMNodeId }).catch(() => {});
      await pressKey(tabId, text);
      did = `Pressed ${text}`;
      break;
    default:
      throw new Error(`Unsupported computer action "${action}".`);
  }

  // ---- after
  const navigated = await nav.settled();
  // BB-077: a load the guard stopped, or a tab the action opened, used to read as
  // "No visible change", and the agent kept clicking. Say what happened instead.
  await guardSettled(tabId);
  const stopped = takeBlockDetail(tabId);
  const notes = [
    stopped ? `${stopped.reason}${stopped.url ? ` URL: ${stopped.url}` : ""}` : "",
    ...nav
      .openedUrls()
      .map(
        (url) =>
          `This opened a new tab${url ? ` at ${url}` : ""}, outside the Sprout group, where Sprout cannot read or act. To follow it, call navigate on tab ${tabId} with that URL (the user is asked if the site is new).`,
      ),
  ].filter(Boolean);

  const tab = await chrome.tabs.get(tabId);
  const nowUrl = tab.url ?? "";
  // A stopped load left the tab where it was: report on this page, not a new map.
  if (navigated && !stopped) {
    const where = originKey(nowUrl) !== origin ? ` to ${originKey(nowUrl) ?? "a new page"}` : "";
    return `${did}.\nThe page changed${where}: call read_page for the new map.`;
  }

  const after = await readForAgent({ tabId }, ctx);
  rememberAfter(tabId, after);
  const nodes = diffMaps(before.map, after.map);
  const textChanges = nodes.navigated ? [] : diffText(before.facts.visibleRuns, after.facts.visibleRuns, before.facts.parentOf, after.facts.parentOf);
  const body = [target && CLICK_ACTIONS.has(action) ? `Target: ${describe(target)}` : "", ...notes, renderDiff(tabId, { ...nodes, changes: [...nodes.changes, ...textChanges] })]
    .filter(Boolean)
    .join("\n");
  return `${did}.\n${await finish(after, body, ctx)}`;
}
