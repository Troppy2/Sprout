/**
 * Diffs after actions (decided 2026-11-15): after a click, type, key, or
 * scroll, the result says what changed instead of the model calling read_page
 * again. The biggest context saving on long tasks.
 *
 *   Clicked ref_12 (button "Add one").
 *   Changed in r3 main: ref_14 button "Counter 2" -> "Counter 3"; added ref_31 button "Undo".
 *
 * Phase 4, step 4.8. diffMaps and diffText are pure (tests/unit/diff.test.ts).
 * Nodes are matched by backendDOMNodeId (like React's keyed reconciliation):
 * the same element keeps its id across reads of one page version.
 */
import { HIDDEN_VALUE } from "../security/sensitive";
import type { TextRun } from "../security/hidden";
import type { PageNode } from "./a11y";
import type { PageMap } from "./pagemap";
import { refFor } from "./refs";

/** Past this many changed lines, say "large change, call read_page" instead. */
export const MAX_DIFF_LINES = 15;
/** Longest text shown for one changed text group. */
const MAX_TEXT = 80;

export interface Change {
  /** Region id ("r3"), or "" for page text outside the map. */
  regionId: string;
  kind: "added" | "removed" | "changed";
  /** The node's backend id as a ref is minted at render time; "" for text. */
  ref: string;
  role: string;
  /** For "changed": before and after of the name, states and value. */
  before?: string;
  after?: string;
  /** The node, so renderDiff can mint its ref. */
  backendDOMNodeId?: number;
  /** "main" or 'form "Subscribe"', for the rendered line. */
  regionLabel?: string;
}

export interface PageDiff {
  /** True when the URL or the region list changed: the old map is useless. */
  navigated: boolean;
  changes: Change[];
}

const quote = (s: string) => JSON.stringify(s);

/** How a node looks to the model, without its ref. Sensitive values never appear. */
export function describeNode(n: PageNode): string {
  let out = quote(n.name);
  if (n.states.length) out += ` [${n.states.join(", ")}]`;
  if (n.sensitive) out += ` value=${HIDDEN_VALUE}`;
  else if (n.value !== undefined) out += ` value=${quote(n.value)}`;
  return out;
}

interface Placed {
  regionId: string;
  regionLabel: string;
  node: PageNode;
}

function index(map: PageMap): Map<number, Placed> {
  const out = new Map<number, Placed>();
  for (const r of map.regions) {
    const regionLabel = `${r.role}${r.name ? ` ${quote(r.name)}` : ""}`;
    for (const n of r.nodes) out.set(n.backendDOMNodeId, { regionId: r.id, regionLabel, node: n });
  }
  return out;
}

const regionKey = (map: PageMap) => map.regions.map((r) => `${r.id}:${r.role}`).join("|");

/**
 * Same id, different name, states or value -> changed. Only in after -> added.
 * Only in before -> removed. Region list differs -> navigated: true.
 */
export function diffMaps(before: PageMap, after: PageMap): PageDiff {
  if (regionKey(before) !== regionKey(after)) return { navigated: true, changes: [] };
  const a = index(before);
  const b = index(after);
  const changes: Change[] = [];
  for (const [id, { regionId, regionLabel, node }] of a) {
    const now = b.get(id);
    if (!now) {
      changes.push({ regionId, regionLabel, kind: "removed", ref: "", role: node.role, before: describeNode(node), backendDOMNodeId: id });
      continue;
    }
    const was = describeNode(node);
    const is = describeNode(now.node);
    if (was !== is || node.role !== now.node.role) {
      changes.push({ regionId: now.regionId, regionLabel: now.regionLabel, kind: "changed", ref: "", role: now.node.role, before: was, after: is, backendDOMNodeId: id });
    }
  }
  for (const [id, { regionId, regionLabel, node }] of b) {
    if (!a.has(id)) changes.push({ regionId, regionLabel, kind: "added", ref: "", role: node.role, after: describeNode(node), backendDOMNodeId: id });
  }
  return { navigated: false, changes };
}

const cap = (s: string) => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}…` : s);

function groupText(runs: TextRun[], parentOf: Map<number, number>): Map<number, string> {
  const out = new Map<number, string>();
  for (const r of runs) {
    const parent = parentOf.get(r.backendNodeId) ?? r.backendNodeId;
    out.set(parent, `${out.get(parent) ? `${out.get(parent)} ` : ""}${r.text}`);
  }
  return out;
}

/**
 * Visible text that is not a control (a counter, a "Saved!" message, a new
 * move in a list). Grouped by parent element, because setting textContent
 * replaces the text node (new id) while the parent stays.
 */
export function diffText(before: TextRun[], after: TextRun[], parentBefore: Map<number, number>, parentAfter: Map<number, number>): Change[] {
  const a = groupText(before, parentBefore);
  const b = groupText(after, parentAfter);
  const changes: Change[] = [];
  for (const [parent, text] of a) {
    const now = b.get(parent);
    if (now === undefined) changes.push({ regionId: "", kind: "removed", ref: "", role: "text", before: quote(cap(text)) });
    else if (now !== text) changes.push({ regionId: "", kind: "changed", ref: "", role: "text", before: quote(cap(text)), after: quote(cap(now)) });
  }
  for (const [parent, text] of b) {
    if (!a.has(parent)) changes.push({ regionId: "", kind: "added", ref: "", role: "text", after: quote(cap(text)) });
  }
  return changes;
}

function renderChange(tabId: number, c: Change): string {
  const who = c.role === "text" ? "text" : `${c.backendDOMNodeId !== undefined ? refFor(tabId, c.backendDOMNodeId) : c.ref} ${c.role}`;
  if (c.kind === "changed") return `${who} ${c.before} -> ${c.after}`;
  if (c.kind === "added") return `added ${who} ${c.after}`;
  return `removed ${who} ${c.before}`;
}

/**
 * One line per region with changes, then page text changes. Over
 * MAX_DIFF_LINES: "Large change (N updates): call read_page." navigated: "The
 * page changed: call read_page for the new map." The rendered diff is page
 * content: the caller wraps it.
 */
export function renderDiff(tabId: number, diff: PageDiff): string {
  if (diff.navigated) return "The page changed: call read_page for the new map.";
  if (diff.changes.length === 0) return "No visible change.";
  if (diff.changes.length > MAX_DIFF_LINES) return `Large change (${diff.changes.length} updates): call read_page for the new map.`;
  const byRegion = new Map<string, Change[]>();
  for (const c of diff.changes) byRegion.set(c.regionId, [...(byRegion.get(c.regionId) ?? []), c]);
  const lines: string[] = [];
  for (const [regionId, list] of byRegion) {
    const label = list[0].regionLabel;
    const head = regionId === "" ? "Text changed" : `Changed in ${regionId}${label ? ` ${label}` : ""}`;
    lines.push(`${head}: ${list.map((c) => renderChange(tabId, c)).join("; ")}`);
  }
  return lines.join("\n");
}
