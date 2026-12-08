import { renderNode } from "../cdp/pagemap";
import { DEFAULT_CONTEXT, type ToolContext } from "../lib/group";
import { requireString } from "./args";
import { finish, isControl, readForAgent } from "./reading";

/**
 * find {tabId, query}: top 5 refs whose role + name best match the query.
 *
 * Plain scoring, no model (blind-spots BS-C3): lowercase, split on non-letters,
 * score = shared words + a bonus when the query names the role ("button",
 * "link", "box"). Ties keep page order. Zero matches returns an empty list with
 * a hint to call read_page. Never invent a ref.
 */

const FIND_STOP = new Set(["the", "a", "an", "to", "of", "my", "for", "on", "in", "and", "with", "this", "that"]);

/** Words in the query that mean "this role". */
const ROLE_WORDS: Record<string, string[]> = {
  button: ["button", "btn"],
  link: ["link"],
  textbox: ["box", "field", "input", "textbox"],
  searchbox: ["search", "box", "field", "searchbox"],
  checkbox: ["checkbox", "check", "box", "tick"],
  radio: ["radio", "option"],
  combobox: ["dropdown", "select", "combobox", "box"],
  listbox: ["list", "listbox"],
  option: ["option"],
  menuitem: ["menu", "item"],
  tab: ["tab"],
  switch: ["switch", "toggle"],
  slider: ["slider"],
  spinbutton: ["number", "spinner"],
  heading: ["heading", "title"],
};

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w && !FIND_STOP.has(w))
    // trays -> tray, so plurals match
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));

/**
 * Plain scoring, no model: shared words between query and name, plus 1 when
 * the query also names the role. A role word alone never matches (score 0).
 */
export function score(query: string, role: string, name: string): number {
  const q = new Set(words(query));
  const n = new Set(words(name));
  let shared = 0;
  for (const w of q) if (n.has(w)) shared++;
  if (shared === 0) return 0;
  const roleWords = ROLE_WORDS[role] ?? [role];
  const namesRole = roleWords.some((w) => q.has(w) && !n.has(w));
  return shared + (namesRole ? 1 : 0);
}

export const MAX_RESULTS = 5;

export async function find(args: unknown, ctx: ToolContext = DEFAULT_CONTEXT): Promise<string> {
  const query = requireString(args, "query");
  if (query.length > 200) throw new Error("query must be at most 200 characters.");
  const read = await readForAgent(args, ctx);

  const regionOf = new Map<number, string>();
  for (const r of read.map.regions) for (const n of r.nodes) regionOf.set(n.backendDOMNodeId, r.id);

  const hits = read.nodes
    .filter(isControl)
    .map((node, order) => ({ node, order, score: score(query, node.role, node.name) }))
    .filter((h) => h.score > 0)
    // best first; ties keep page order
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, MAX_RESULTS);

  if (hits.length === 0) {
    return finish(read, `${read.scanLine}\nNo match for that query. Call read_page for the page map.`, ctx);
  }
  const lines = hits.map((h) => `${renderNode(read.tabId, h.node)} (${regionOf.get(h.node.backendDOMNodeId) ?? "r0"})`);
  return finish(read, `${read.scanLine}\n${lines.join("\n")}`, ctx);
}
