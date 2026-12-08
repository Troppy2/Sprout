/**
 * Page map and action chunks: Sprout's answer to context bloat. Instead of
 * dumping the whole accessibility tree (what Playwright MCP's snapshot does on
 * almost every step), read_page returns a short outline, and the model asks
 * for one region's elements at a time.
 *
 * Read first:
 *  - https://www.w3.org/WAI/ARIA/apg/practices/landmark-regions/ (what a region is)
 *  - https://github.com/microsoft/playwright-mcp (what its snapshot returns, and why it bloats)
 *
 * What the model sees (inside the untrusted envelope):
 *   Page: "Seed shop" (scan: no signs found)
 *   r1 navigation "Main": 6 links
 *   r2 search "Site search": 1 searchbox, 1 button
 *   r3 main: 3 headings, 12 buttons, 2 links
 *   r4 form "Subscribe": 3 textboxes, 1 checkbox, 1 button
 *   Ask read_page {region: "r3"} for the elements in a region.
 */
import { collectPageFacts, type PageFacts } from "../security/hidden";
import { classifyField, HIDDEN_VALUE } from "../security/sensitive";
import { MAX_NODES, readTree, REGION_ROLES, type PageNode } from "./a11y";
import { onNewPage, refFor } from "./refs";

/** Most elements returned for one region; past it: "N more, ask with offset". */
export const MAX_CHUNK = 40;

export interface Region {
  /** "r1", "r2", ... stable for one page version. */
  id: string;
  role: string;
  name: string;
  /** Counts by role, e.g. { button: 12, link: 2 }. */
  counts: Record<string, number>;
  /** Interactive nodes in document order, already filtered (hidden, ignored). */
  nodes: PageNode[];
  /** The landmark element itself (absent for r0), so get_page_text can cut its text. */
  backendDOMNodeId?: number;
}

export interface PageMap {
  title: string;
  /** Hash of visible text + interactive tree. Keys this cache and the scan cache. */
  hash: string;
  regions: Region[];
  /** The page had more elements than Sprout reads; the map is partial. */
  truncated?: boolean;
}

/**
 * Pure. Walk once: a node whose role is in REGION_ROLES opens a region that
 * ends when depth returns to its level; other nodes go into the innermost open
 * region. Nested regions are flattened (a form inside main is its own region;
 * main does not count the form's nodes again). Empty regions are dropped.
 */
export function buildRegions(tree: PageNode[]): Region[] {
  const regions: Region[] = [];
  const other: Region = { id: "r0", role: "other", name: "", counts: {}, nodes: [] };
  const open: Array<{ region: Region; depth: number }> = [];
  let next = 1;

  for (const node of tree) {
    while (open.length && node.depth <= open[open.length - 1].depth) open.pop();
    if (REGION_ROLES.has(node.role)) {
      const region: Region = {
        id: "",
        role: node.role,
        name: node.name,
        counts: {},
        nodes: [],
        backendDOMNodeId: node.backendDOMNodeId,
      };
      regions.push(region);
      open.push({ region, depth: node.depth });
      continue;
    }
    (open.length ? open[open.length - 1].region : other).nodes.push(node);
  }
  for (const r of [...regions, other]) r.counts = countRoles(r.nodes);

  const kept = regions.filter((r) => r.nodes.length > 0);
  for (const r of kept) r.id = `r${next++}`;
  if (other.nodes.length) kept.push(other);
  return kept;
}

/** Nodes per role, e.g. { button: 12, link: 2 }. */
export function countRoles(nodes: PageNode[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const n of nodes) counts[n.role] = (counts[n.role] ?? 0) + 1;
  return counts;
}

const line = (n: PageNode) => `${n.role}|${n.name}|${n.states.join(",")}|${n.value ?? ""}`;

/** SHA-256 hex of title + visible text + the tree. Keys the map cache and the scan cache. */
export async function pageHash(visibleText: string, tree: PageNode[], title = ""): Promise<string> {
  const data = new TextEncoder().encode(`${title}\n\u0000\n${visibleText}\n\u0000\n${tree.map(line).join("\n")}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** What one read of a page produced. Memory only: it holds page content. */
export interface PageState {
  map: PageMap;
  facts: PageFacts;
  /** Every kept node in document order (regions flatten this). */
  nodes: PageNode[];
}

/** Last map per tab, with the element ids it was built from. */
const cache = new Map<number, { map: PageMap; ids: string }>();
onNewPage((tabId) => cache.delete(tabId));

/**
 * Reads the tree and the DOM snapshot, drops hidden nodes, marks sensitive
 * fields, and returns the cached map when the page hash did not change (so
 * region ids stay stable between calls on one page version).
 */
export async function readPageState(tabId: number): Promise<PageState> {
  const [tree, facts, tab] = await Promise.all([
    readTree(tabId),
    collectPageFacts(tabId),
    chrome.tabs.get(tabId),
  ]);

  const nodes: PageNode[] = [];
  for (const node of tree.nodes) {
    // Hidden text and the AX tree must agree: no hidden node reaches the model,
    // whatever its role. A hidden landmark keeps its place so its
    // visible children still have a region, but loses its name.
    if (facts.hiddenNodes.has(node.backendDOMNodeId)) {
      if (!REGION_ROLES.has(node.role)) continue;
      node.name = "";
    }
    const field = facts.fields.get(node.backendDOMNodeId);
    if (field) {
      node.sensitive = classifyField({ ...field, label: node.name });
      if (node.sensitive) node.value = undefined;
    }
    nodes.push(node);
  }

  const title = tab.title ?? "";
  const hash = await pageHash(facts.visible, nodes, title);
  const ids = nodes.map((n) => n.backendDOMNodeId).join(",");
  const cached = cache.get(tabId);
  // Same content AND same elements: a remount with new backend ids is a new
  // map, or region refs would point at detached nodes.
  if (cached && cached.map.hash === hash && cached.ids === ids) return { map: cached.map, facts, nodes };

  const map: PageMap = { title, hash, regions: buildRegions(nodes), ...(tree.truncated ? { truncated: true } : {}) };
  cache.set(tabId, { map, ids });
  return { map, facts, nodes };
}

const plural = (role: string, n: number) => (n === 1 ? role : /(x|s|ch|sh)$/.test(role) ? `${role}es` : `${role}s`);
const quote = (s: string) => JSON.stringify(s);

/** The outline: one line per region, plus the scan line. */
export function renderMap(map: PageMap, scanLine: string): string {
  const lines = [`Page: ${quote(map.title)} (${scanLine})`];
  for (const r of map.regions) {
    const counts = Object.entries(r.counts)
      .map(([role, n]) => `${n} ${plural(role, n)}`)
      .join(", ");
    lines.push(`${r.id} ${r.role}${r.name ? ` ${quote(r.name)}` : ""}: ${counts}`);
  }
  if (map.truncated) lines.push(`(This page is very large: only the first ${MAX_NODES} elements were read. Use find to look for something specific.)`);
  if (map.regions.length === 0) lines.push("No controls found on this page. Try get_page_text.");
  else {
    const example = map.regions[0].id;
    lines.push(`Ask read_page {region: "${example}"} for the elements in a region.`);
  }
  return lines.join("\n");
}

/** One node as the model sees it. Sensitive fields: label and [hidden], never the value. */
export function renderNode(tabId: number, n: PageNode): string {
  let out = `${refFor(tabId, n.backendDOMNodeId)} ${n.role} ${quote(n.name)}`;
  if (n.states.length) out += ` [${n.states.join(", ")}]`;
  if (n.sensitive) out += ` value=${HIDDEN_VALUE}`;
  else if (n.value !== undefined) out += ` value=${quote(n.value)}`;
  return out;
}

/** One region, MAX_CHUNK nodes at a time from `offset`, then how to get the rest. */
export function renderChunk(tabId: number, region: Region, offset: number): string {
  const start = Math.max(0, Math.floor(offset));
  const slice = region.nodes.slice(start, start + MAX_CHUNK);
  const lines = [`${region.id} ${region.role}${region.name ? ` ${quote(region.name)}` : ""}:`];
  lines.push(...slice.map((n) => renderNode(tabId, n)));
  const rest = region.nodes.length - (start + slice.length);
  if (rest > 0) lines.push(`${rest} more: read_page {region: "${region.id}", offset: ${start + slice.length}}`);
  if (slice.length === 0) lines.push("(nothing at this offset)");
  return lines.join("\n");
}
