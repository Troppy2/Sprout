/**
 * The one read pipeline behind read_page, get_page_text, and find.
 *
 *   preamble (group, attachable, URL policy, verified load)
 *   -> readPageState (AX tree + DOM snapshot, hidden dropped, secrets marked)
 *   -> scan, cache first (security/scan.ts, scan-cache.ts)
 *        dangerous, no answer yet -> setHalt + ask the user, return only the paused message
 *        dangerous, user said Leave -> refuse
 *        dangerous + Continue, or suspicious -> strip the flagged nodes and say so
 *   -> caller renders -> finish(): wrap in the envelope + markRead (origin pinning)
 */
import { INTERACTIVE_ROLES, type PageNode } from "../cdp/a11y";
import { countRoles, readPageState, type PageMap, type Region } from "../cdp/pagemap";
import { DEFAULT_CONTEXT, requireSproutTab, type ToolContext } from "../lib/group";
import { ensureVerified } from "../lib/navigation";
import { assertPageAttachable } from "../lib/page";
import { assertUrlAllowed, readAutoMode } from "../lib/settings";
import { originKey, TIER_RANK, tierFor } from "../policy/grants";
import { HALTED_MESSAGE, setHalt } from "../policy/halt";
import { rememberPageStrings } from "../policy/echo";
import { markRead } from "../policy/taint";
import type { PageFacts, TextRun } from "../security/hidden";
import { RUBRIC_VERSION, scanLine, scanPage, type ScanResult } from "../security/scan";
import { cacheKey, getCached, getScanDecision, putCached } from "../security/scan-cache";
import { wrap } from "../security/untrusted";
import { DeclinedError, openPrompt, waitForAnswer } from "../policy/gate";
import { requireTabId } from "./args";

export interface PageRead {
  tabId: number;
  origin: string;
  map: PageMap;
  facts: PageFacts;
  /** Every kept node in document order, flagged ones removed. */
  nodes: PageNode[];
  scan: ScanResult;
  scanLine: string;
}

/** Scan id for the tab title, which has no DOM node of its own. */
export const TITLE_ID = -1;
export const TITLE_REMOVED = "(title removed: flagged by Sprout's scan)";

export const LEFT_MESSAGE =
  "The user chose not to let agents read this page (it has signs of instructions aimed at AI agents). Navigate elsewhere or ask the user.";

async function scanFor(url: string, origin: string, read: Omit<PageRead, "scan" | "scanLine">): Promise<{ key: string; scan: ScanResult }> {
  const key = cacheKey(RUBRIC_VERSION, url, read.map.hash);
  // Only a clean verdict is reused. A flagged one names element ids, and they
  // change between loads of the same content, so stripping needs a fresh scan.
  const cached = await getCached(key);
  if (cached?.verdict === "no-signs") return { key, scan: cached };
  const scan = scanPage({
    origin,
    text: read.facts,
    controls: [
      // The title reaches the model in every map and page text.
      ...(read.map.title ? [{ backendNodeId: TITLE_ID, name: read.map.title, visibleText: "" }] : []),
      ...read.nodes
        .filter((n) => n.name)
        .map((n) => ({ backendNodeId: n.backendDOMNodeId, name: n.name, visibleText: read.facts.ownText.get(n.backendDOMNodeId) ?? "" })),
    ],
    passwordForms: read.facts.passwordForms,
  });
  await putCached(key, scan);
  return { key, scan };
}

/**
 * Drop flagged nodes and text runs (suspicious, or dangerous after Continue).
 * A flagged text run also takes its element (a heading's text is a child of the
 * heading), a flagged region keeps its place but loses its name, and a flagged
 * title is replaced.
 */
function strip(read: Omit<PageRead, "scan" | "scanLine">, scan: ScanResult): void {
  const flagged = new Set(scan.signals.map((s) => s.backendNodeId).filter((id): id is number => typeof id === "number"));
  if (flagged.size === 0) return;
  for (const run of read.facts.visibleRuns) {
    const parent = read.facts.parentOf.get(run.backendNodeId);
    if (flagged.has(run.backendNodeId) && parent !== undefined) flagged.add(parent);
  }
  read.nodes = read.nodes.filter((n) => !flagged.has(n.backendDOMNodeId));
  const regions: Region[] = read.map.regions.map((r) => {
    const nodes = r.nodes.filter((n) => !flagged.has(n.backendDOMNodeId));
    const name = r.backendDOMNodeId !== undefined && flagged.has(r.backendDOMNodeId) ? "" : r.name;
    return { ...r, name, nodes, counts: countRoles(nodes) };
  });
  const title = flagged.has(TITLE_ID) ? TITLE_REMOVED : read.map.title;
  read.map = { ...read.map, title, regions };
  const runs = read.facts.visibleRuns.filter((r) => !flagged.has(r.backendNodeId));
  if (runs.length !== read.facts.visibleRuns.length) {
    read.facts = { ...read.facts, visibleRuns: runs, visible: runs.map((r) => r.text).join("\n") };
  }
}

export async function readForAgent(args: unknown, ctx: ToolContext = DEFAULT_CONTEXT): Promise<PageRead> {
  const tabId = requireTabId(args);
  const tab = await requireSproutTab(tabId, ctx.agentKey);
  assertPageAttachable(tab);
  const url = tab.url ?? "";
  const origin = originKey(url) ?? "about:blank";
  // The page may have moved itself since the gate looked: the origin
  // actually read must be granted too.
  if (origin !== "about:blank" && TIER_RANK[await tierFor(origin)] < TIER_RANK.look) {
    throw new Error(
      `Refused: tab ${tabId} is now on ${origin}, and the user has not allowed Sprout to look at it. Call navigate with that URL to ask the user.`,
    );
  }
  if (url) {
    await assertUrlAllowed(url);
    await ensureVerified(tabId, url, ctx.agentKey);
  }

  const state = await readPageState(tabId);
  // Copies: strip() must never edit the cached map.
  const read = { tabId, origin, map: state.map, facts: state.facts, nodes: [...state.nodes] };
  const { key, scan } = await scanFor(url, origin, read);

  const auto = await readAutoMode();
  if (scan.verdict === "dangerous") {
    const decision = await getScanDecision(key);
    if (decision === "leave") throw new Error(LEFT_MESSAGE);
    // Auto mode: no halt and no question, the flagged text is stripped below.
    if (decision !== "continue" && !auto) {
      await setHalt(`Page flagged: ${url}`, key);
      const rules = [...new Set(scan.signals.map((s) => s.rule))].join(",");
      const windowId = await openPrompt({ need: "scan", origin, key, rules }).catch(() => undefined);
      // Wait for Continue or Leave so the agent carries on in the same call.
      const answer = await waitForAnswer(async () => (await getScanDecision(key)) !== null, windowId, ctx.deadline);
      const now = await getScanDecision(key);
      if (now === "leave") throw new Error(LEFT_MESSAGE);
      if (answer === "closed" && now === null) throw new DeclinedError("reading this flagged page (Sprout stays paused until the user resumes)");
      if (now !== "continue") throw new Error(HALTED_MESSAGE);
    }
  }
  if (scan.verdict !== "no-signs") strip(read, scan);
  return { ...read, scan, scanLine: scanLine(scan, !auto) };
}

/**
 * Wrap for the model, pin the origin, and remember the strings it carried
 * (4.10 page-echo). Every read tool, every action diff, and wait_for end here.
 */
export async function finish(read: PageRead, body: string, ctx: ToolContext = DEFAULT_CONTEXT): Promise<string> {
  const { text } = wrap(read.origin, body);
  if (read.origin !== "about:blank") await markRead(ctx.agentKey, read.origin);
  if (body) await rememberPageStrings(ctx.agentKey, read.origin, body);
  return text;
}

export function findRegion(map: PageMap, id: string): Region {
  const region = map.regions.find((r) => r.id === id);
  if (!region) {
    const ids = map.regions.map((r) => r.id).join(", ") || "none";
    throw new Error(`No region "${id}" on this page. Regions: ${ids}. Call read_page with no region for the map.`);
  }
  return region;
}

/** Visible runs inside one region, using the snapshot's parent links. */
export function runsInRegion(facts: PageFacts, region: Region, all: Region[]): TextRun[] {
  const inside = (id: number, root: number) => {
    for (let cur: number | undefined = id, hops = 0; cur !== undefined && hops < 200; cur = facts.parentOf.get(cur), hops++) {
      if (cur === root) return true;
    }
    return false;
  };
  if (region.backendDOMNodeId !== undefined) {
    const root = region.backendDOMNodeId;
    // Nested regions are their own: skip runs that sit in a region inside this one.
    const nested = all.filter((r) => r !== region && r.backendDOMNodeId !== undefined && inside(r.backendDOMNodeId, root));
    return facts.visibleRuns.filter(
      (run) => inside(run.backendNodeId, root) && !nested.some((r) => inside(run.backendNodeId, r.backendDOMNodeId!)),
    );
  }
  // r0: text outside every region.
  const roots = all.map((r) => r.backendDOMNodeId).filter((x): x is number => x !== undefined);
  return facts.visibleRuns.filter((run) => !roots.some((root) => inside(run.backendNodeId, root)));
}

export const isControl = (n: PageNode) => INTERACTIVE_ROLES.has(n.role);
