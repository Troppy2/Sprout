/**
 * The pure half of wait_for (phase 4, step 4.12), plus the per-tab memory it
 * keeps in the worker: cursors (`since`) and the last action's "after" read.
 *
 * - A snapshot (Snap) is what one read of a scope looks like: each control by
 *   backend id ("n:<id>"), each visible text group by its parent ("t:<id>"),
 *   and the scope's visible text.
 * - conditionMet decides one wait mode from a baseline and the current snap.
 * - NoiseTracker ignores a node whose text changes only in digits again and
 *   again (a clock), and reports it.
 *
 * Memory only (it holds page content), cleared on main-frame navigation and
 * tab close. A worker restart forgets it: the caller then returns
 * baseline_reset.
 */
import type { PageMap, Region } from "../cdp/pagemap";
import { describeNode } from "../cdp/diff";
import { onNewPage, refFor } from "../cdp/refs";
import type { PageFacts } from "../security/hidden";
import { runsInRegion, type PageRead } from "../tools/reading";

export type WaitMode = "text_appears" | "text_gone" | "ref_changes" | "region_changes";

export interface SnapEntry {
  kind: "node" | "text";
  /** backend id of the node, or of the text group's parent element. */
  id: number;
  role: string;
  /** How it looks to the model (describeNode, or the quoted text). */
  line: string;
  regionId: string;
  regionLabel: string;
}

export interface Snap {
  entries: Map<string, SnapEntry>;
  /** Visible text of the scope, in document order. */
  text: string;
}

/** undefined = the whole page; landmark = one region's element; other = r0 (outside every region). */
export interface Scope {
  landmark?: number;
  other?: boolean;
}

type Readish = { map: PageMap; facts: Pick<PageFacts, "visibleRuns" | "parentOf"> };

const quote = (s: string) => JSON.stringify(s);
const regionLabel = (r: Region) => `${r.role}${r.name ? ` ${quote(r.name)}` : ""}`;

/** "r3" on the current map -> a scope that survives region renumbering. */
export function scopeFor(map: PageMap, regionId: string): Scope {
  const r = map.regions.find((x) => x.id === regionId);
  if (!r) {
    const ids = map.regions.map((x) => x.id).join(", ") || "none";
    throw new Error(`No region "${regionId}" on this page. Regions: ${ids}. Call read_page for the map.`);
  }
  return r.backendDOMNodeId === undefined ? { other: true } : { landmark: r.backendDOMNodeId };
}

function regionsIn(read: Readish, scope?: Scope): Region[] {
  if (!scope) return read.map.regions;
  if (scope.other) return read.map.regions.filter((r) => r.backendDOMNodeId === undefined);
  return read.map.regions.filter((r) => r.backendDOMNodeId === scope.landmark);
}

export function snapOf(read: Readish, scope?: Scope): Snap {
  const entries = new Map<string, SnapEntry>();
  const texts: string[] = [];
  for (const r of regionsIn(read, scope)) {
    for (const n of r.nodes) {
      entries.set(`n:${n.backendDOMNodeId}`, { kind: "node", id: n.backendDOMNodeId, role: n.role, line: describeNode(n), regionId: r.id, regionLabel: regionLabel(r) });
    }
  }
  const runs = scope ? regionsIn(read, scope).flatMap((r) => runsInRegion(read.facts as PageFacts, r, read.map.regions)) : read.facts.visibleRuns;
  const groups = new Map<number, string[]>();
  for (const run of runs) {
    const parent = read.facts.parentOf.get(run.backendNodeId) ?? run.backendNodeId;
    groups.set(parent, [...(groups.get(parent) ?? []), run.text]);
    texts.push(run.text);
  }
  const owner = scope ? regionsIn(read, scope)[0] : undefined;
  for (const [parent, parts] of groups) {
    entries.set(`t:${parent}`, { kind: "text", id: parent, role: "text", line: quote(parts.join(" ")), regionId: owner?.id ?? "", regionLabel: owner ? regionLabel(owner) : "" });
  }
  return { entries, text: texts.join("\n") };
}

const mask = (s: string) => s.replace(/\d+/g, "#");

/** Keys that differ; a change that is only in digits is listed apart. */
export function changedKeys(before: Snap, after: Snap, skip: Set<string>): { real: string[]; digitOnly: string[] } {
  const real: string[] = [];
  const digitOnly: string[] = [];
  const keys = new Set([...before.entries.keys(), ...after.entries.keys()]);
  for (const k of keys) {
    if (skip.has(k)) continue;
    const a = before.entries.get(k)?.line;
    const b = after.entries.get(k)?.line;
    if (a === b) continue;
    if (a !== undefined && b !== undefined && mask(a) === mask(b)) digitOnly.push(k);
    else real.push(k);
  }
  return { real, digitOnly };
}

export interface ConditionArgs {
  text?: string;
  /** "n:<id>" for ref_changes. */
  refKey?: string;
  /** ignore refs and noisy keys. */
  skip: Set<string>;
  /** digit-only changes that held still long enough to count (NoiseTracker.promoted). */
  promote: Set<string>;
}

export function conditionMet(mode: WaitMode, before: Snap, after: Snap, args: ConditionArgs): boolean {
  if (mode === "text_appears" || mode === "text_gone") {
    const has = after.text.toLowerCase().includes((args.text ?? "").toLowerCase());
    return mode === "text_appears" ? has : !has;
  }
  const { real, digitOnly } = changedKeys(before, after, args.skip);
  const counted = [...real, ...digitOnly.filter((k) => args.promote.has(k))];
  if (mode === "ref_changes") return args.refKey !== undefined && counted.includes(args.refKey);
  return counted.length > 0;
}

/**
 * A node whose text changes only in digits 2+ times during one wait is noise
 * (a clock, a timer, a view counter): ignored for the rest of the wait and
 * reported. A single digit change counts once it has held for `confirmMs`.
 */
export class NoiseTracker {
  private hits = new Map<string, number[]>();
  constructor(private readonly confirmMs: number) {}

  observe(prev: Snap, next: Snap, now: number): void {
    for (const k of changedKeys(prev, next, new Set()).digitOnly) this.hits.set(k, [...(this.hits.get(k) ?? []), now]);
  }

  noisy(): Set<string> {
    return new Set([...this.hits].filter(([, t]) => t.length >= 2).map(([k]) => k));
  }

  /** Digit-only keys (vs the baseline) seen changing once and then still for confirmMs. */
  promoted(digitOnly: string[], now: number): Set<string> {
    const out = new Set<string>();
    for (const k of digitOnly) {
      const t = this.hits.get(k);
      if (t && t.length === 1 && now - t[0] >= this.confirmMs) out.add(k);
    }
    return out;
  }

  /** One line per ignored key. */
  report(tabId: number, current: Snap): string[] {
    return [...this.hits]
      .filter(([, t]) => t.length >= 2)
      .map(([k, t]) => {
        const every = Math.max(1, Math.round((t[t.length - 1] - t[0]) / (t.length - 1) / 1000));
        const e = current.entries.get(k);
        const who = e?.kind === "node" ? refFor(tabId, e.id) : `text ${e?.line ?? ""}`.trim();
        return `ignored ${who}: changes every ~${every} s`;
      });
  }
}

// ------------------------------------------------------------- per-tab memory

/** Random block per worker run, like refs: a cursor from before a restart never matches. */
const RUN_BASE = (1 + Math.floor(Math.random() * 999)) * 1000;
let nextCursor = RUN_BASE;
export const MAX_CURSORS = 5;

const cursors = new Map<number, Array<{ id: string; read: PageRead }>>();
const lastAfter = new Map<number, PageRead>();

onNewPage((tabId) => {
  cursors.delete(tabId);
  lastAfter.delete(tabId);
});

/** Stores the read under a new cursor id; keeps the last MAX_CURSORS per tab. */
export function saveCursor(tabId: number, read: PageRead): string {
  const id = `c_${nextCursor++}`;
  const list = [...(cursors.get(tabId) ?? []), { id, read }].slice(-MAX_CURSORS);
  cursors.set(tabId, list);
  return id;
}

export function getCursor(tabId: number, id: string): PageRead | undefined {
  return cursors.get(tabId)?.find((c) => c.id === id)?.read;
}

/** runAction saves its "after" read, so wait_for never counts the agent's own action as a change. */
export function rememberAfter(tabId: number, read: PageRead): void {
  lastAfter.set(tabId, read);
}

export function lastAfterFor(tabId: number): PageRead | undefined {
  return lastAfter.get(tabId);
}
