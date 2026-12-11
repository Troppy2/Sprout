/**
 * The central gate (INV-3). Every tool call passes `gate()` before its handler
 * runs. background.ts calls it in `handleMessage`; no tool file is allowed to
 * skip it.
 *
 * Order of checks (cheapest and strongest first):
 *   1. halted?           -> generic "paused" error, nothing else (policy/halt.ts)
 *   2. tool class        -> meta tools pass, unknown tools fail closed
 *   3. tab in group?     -> requireSproutTab (lib/group.ts)
 *   4. origin grant      -> needs look or act on the tab's CURRENT origin
 *   5. navigate target   -> needs at least look on the TARGET origin (egress rule)
 *   6. origin pinning    -> after reading origin A, a move to B asks once (policy/taint.ts)
 *
 * A missing grant opens the approve window and WAITS for the answer (all prompts
 * of one call share ANSWER_WAIT_MS, under the server's 45 s call timeout), so the agent carries on
 * in the same call. Deny (window closed) fails fast with `declined`; no answer
 * in time throws `needs_grant` and the model retries once the user answers.
 * (Changed 2026-12-07: throwing at once made the model stop and wait for a re-prompt.)
 */
import { send } from "../cdp/attach";
import { DEFAULT_CONTEXT, requireSproutTab, type ToolContext } from "../lib/group";
import { optionalString, requireTabId } from "../tools/args";
import { originKey, TIER_RANK, tierFor, type Tier } from "./grants";
import { confirmOrThrow } from "./confirm";
import { echoedFrom } from "./echo";
import { assertNotHalted } from "./halt";
import { pinnedFrom } from "./taint";

/** How much power a tool needs. Unknown tools are not in this map and fail closed. */
export type ToolClass = "meta" | "navigate" | "look" | "act";

/** Fill in as tools are added. Each new tool MUST get a row or the gate refuses it. */
export const TOOL_CLASS: Record<string, ToolClass> = {
  ping: "meta",
  tabs_context: "meta",
  tabs_create: "navigate",
  navigate: "navigate",
  read_page: "look",
  get_page_text: "look",
  find: "look",
  wait_for: "look",
  fill_credential: "act",
  // computer is mixed: "screenshot" is look, every other action is act. See classify().
};

/** The tier a class needs on the relevant origin. Meta needs nothing. */
export const REQUIRED_TIER: Record<ToolClass, Tier> = {
  meta: "none",
  navigate: "look",
  look: "look",
  act: "act",
};

/** Thrown when the user has to approve an origin first. The message tells the model to wait and retry. */
export class NeedsGrantError extends Error {
  readonly code = "needs_grant";
  constructor(
    readonly origin: string,
    readonly needed: Tier,
  ) {
    super(
      `Sprout needs the user's permission to ${needed === "act" ? "act on" : "look at"} ${origin}, and they have not answered yet. ` +
        "An approval window is open in Chrome. Tell the user to answer it, then retry this call once.",
    );
  }
}

/** Thrown when a move away from a read origin needs the user's one-time confirm. */
export class PinnedMoveError extends Error {
  readonly code = "needs_confirm";
  constructor(
    readonly from: string,
    readonly to: string,
  ) {
    super(
      `You read ${from} and now want to open ${to}. Sprout asks the user before carrying page content to a new site. ` +
        "A confirm window is open in Chrome and has not been answered yet. Tell the user to answer it, then retry this call once.",
    );
  }
}

/** The user closed an approve window without allowing. The model must not retry on its own. */
export class DeclinedError extends Error {
  readonly code = "declined";
  constructor(what: string) {
    super(`The user declined ${what}. Do not retry on your own; ask the user what to do instead.`);
  }
}

/** How long one call waits for the user's answer, across ALL its prompts. Must stay under the server's 45 s call timeout. */
export const ANSWER_WAIT_MS = 30_000;
// Unit tests set a short default (tests/helpers/test-env.ts) so needs_grant cases stay fast.
let answerWaitMs: number = (globalThis as { __SPROUT_ANSWER_WAIT_MS?: number }).__SPROUT_ANSWER_WAIT_MS ?? ANSWER_WAIT_MS;
/** Tests only. */
export function setAnswerWaitMs(ms: number): void {
  answerWaitMs = ms;
}

/** The deadline for a call that starts now. background.ts stamps it on the context. */
export function callDeadline(): number {
  return Date.now() + answerWaitMs;
}

export type Answer = "yes" | "closed" | "timeout";

/**
 * Resolves "yes" as soon as `check` passes (storage change or a 250 ms poll),
 * "closed" when the window goes away without it passing, "timeout" at
 * `deadline` (default: answerWaitMs from now).
 */
export function waitForAnswer(check: () => Promise<boolean>, windowId: number | undefined, deadline?: number): Promise<Answer> {
  const ms = Math.max(0, (deadline ?? callDeadline()) - Date.now());
  return new Promise((resolve) => {
    let done = false;
    const test = () =>
      void check()
        .then((ok) => ok && finish("yes"))
        .catch(() => {});
    const onRemoved = (id: number) => {
      if (id !== windowId) return;
      void check()
        .then((ok) => finish(ok ? "yes" : "closed"))
        .catch(() => finish("closed"));
    };
    const poll = setInterval(test, 250);
    const timer = setTimeout(() => finish("timeout"), ms);
    chrome.storage.onChanged.addListener(test);
    chrome.windows?.onRemoved.addListener(onRemoved);
    function finish(answer: Answer): void {
      if (done) return;
      done = true;
      clearInterval(poll);
      clearTimeout(timer);
      chrome.storage.onChanged.removeListener(test);
      chrome.windows?.onRemoved.removeListener(onRemoved);
      resolve(answer);
    }
    test();
  });
}

export function classify(tool: string, args: unknown): ToolClass | undefined {
  if (tool === "computer") {
    const action = typeof args === "object" && args !== null ? (args as Record<string, unknown>).action : undefined;
    // screenshot and wait only look; every other action acts.
    return action === "screenshot" || action === "wait" ? "look" : "act";
  }
  return Object.hasOwn(TOOL_CLASS, tool) ? TOOL_CLASS[tool] : undefined;
}

/** Open prompt windows: `${slot}#${windowId}`. One window per slot at a time. */
const openWindows = new Set<string>();

chrome.windows?.onRemoved.addListener((windowId) => {
  for (const key of openWindows) {
    if (key.endsWith(`#${windowId}`)) openWindows.delete(key);
  }
});

/**
 * Opens approve.html for one slot, or returns the window already open for it.
 * The slot names exactly what is asked (grant:origin:tier, move:origin,
 * scan:key), so a look window is never reused for an act request.
 */
async function openWindow(slot: string, params: Record<string, string>, size: { width: number; height: number }): Promise<number | undefined> {
  const prefix = `${slot}#`;
  const existing = [...openWindows].find((k) => k.startsWith(prefix));
  if (existing) return Number(existing.slice(prefix.length));
  const opened = await chrome.windows.create({
    url: `approve/approve.html?${new URLSearchParams(params).toString()}`,
    type: "popup",
    ...size,
    focused: true,
  });
  if (typeof opened?.id === "number") openWindows.add(`${prefix}${opened.id}`);
  return opened?.id;
}

export function openApproval(origin: string, needed: Tier): Promise<number | undefined> {
  return openWindow(`grant:${origin}:${needed}`, { origin, need: needed }, { width: 420, height: 360 });
}

/** need=move (origin pinning) and need=scan (a dangerous page, one window per page version). */
export function openPrompt(params: { need: "move" | "scan"; origin: string } & Record<string, string>): Promise<number | undefined> {
  const slot = params.need === "scan" ? `scan:${params.key ?? params.origin}` : `move:${params.origin}`;
  return openWindow(slot, params, { width: 440, height: 400 });
}

/** Thrown when the prompt window could not be opened: waiting would only hang. */
function noWindow(what: string): Error {
  return new Error(`Sprout could not open its approval window for ${what}. Ask the user to allow it from the Sprout dashboard, then retry.`);
}

async function requireTier(origin: string, needed: Tier, deadline: number | undefined): Promise<void> {
  const sufficient = async () => TIER_RANK[await tierFor(origin)] >= TIER_RANK[needed];
  if (await sufficient()) return;
  const windowId = await openApproval(origin, needed).catch(() => undefined);
  if (windowId === undefined) throw noWindow(origin);
  const answer = await waitForAnswer(sufficient, windowId, deadline);
  if (answer === "yes") return;
  if (answer === "closed") throw new DeclinedError(`access to ${origin}`);
  throw new NeedsGrantError(origin, needed);
}

/**
 * Where a navigation will land, checked BEFORE it moves: look on the target,
 * then the pinned-move confirm. navigate, tabs_create, and back/forward use it.
 */
async function requireTarget(origin: string, ctx: ToolContext, deadline: number | undefined): Promise<void> {
  await requireTier(origin, REQUIRED_TIER.navigate, deadline);
  const from = await pinnedFrom(ctx.agentKey, origin);
  if (!from) return;
  const windowId = await openPrompt({ need: "move", origin, from, agent: ctx.agentKey }).catch(() => undefined);
  if (windowId === undefined) throw noWindow(`opening ${origin}`);
  const moved = async () => (await pinnedFrom(ctx.agentKey, origin)) === null;
  const answer = await waitForAnswer(moved, windowId, deadline);
  if (answer === "closed") throw new DeclinedError(`opening ${origin} after reading ${from}`);
  if (answer !== "yes") throw new PinnedMoveError(from, origin);
}

/** The URL a back/forward will load, from the tab's own history. */
async function historyTarget(tabId: number, direction: "back" | "forward"): Promise<string | null> {
  const history = await send<{ currentIndex: number; entries: Array<{ url: string }> }>(tabId, "Page.getNavigationHistory");
  const entry = history.entries[history.currentIndex + (direction === "back" ? -1 : 1)];
  return entry?.url ?? null; // nothing there: the handler says so
}

function targetOrigin(url: string): string | null {
  if (url === "about:blank") return null;
  const origin = originKey(url);
  if (!origin) throw new Error(`Blocked URL "${url}". Sprout only opens http: and https: pages.`);
  return origin;
}

export async function gate(tool: string, args: unknown, ctx: ToolContext = DEFAULT_CONTEXT): Promise<void> {
  await assertNotHalted();

  const toolClass = classify(tool, args);
  if (!toolClass) throw new Error(`Refused: unknown tool "${tool}".`);
  if (toolClass === "meta") return;
  const deadline = ctx.deadline ?? callDeadline();

  if (toolClass === "navigate") {
    let target = optionalString(args, "url");
    if (tool === "navigate") {
      const tabId = requireTabId(args);
      await requireSproutTab(tabId, ctx.agentKey);
      if (target === "back" || target === "forward") target = (await historyTarget(tabId, target)) ?? undefined;
    }
    const origin = target === undefined ? null : targetOrigin(target);
    if (origin) await requireTarget(origin, ctx, deadline);
    // 4.10: a URL the agent read on ANOTHER origin (an injected "now go to ...") asks once more.
    if (origin && target) {
      const echo = await echoedFrom(ctx.agentKey, target);
      if (echo && echo.origin !== origin) {
        await confirmOrThrow("echo", { origin: echo.origin, detail: echo.excerpt }, `opening a URL that came from ${echo.origin}`, deadline);
      }
    }
  } else {
    const tab = await requireSproutTab(requireTabId(args), ctx.agentKey);
    // A tab that has not committed yet is judged by where it is going.
    const url = tab.url || tab.pendingUrl || "";
    if (url !== "" && url !== "about:blank") {
      const origin = originKey(url);
      if (!origin) throw new Error(`Refused: Sprout cannot ${toolClass === "act" ? "act on" : "read"} ${url}.`);
      await requireTier(origin, REQUIRED_TIER[toolClass], deadline);
    }
  }
  // The user may have pressed Stop (or another page halted) while this call waited.
  await assertNotHalted();
}
