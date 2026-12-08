/**
 * Accessibility tree reader for read_page and find.
 *
 * CDP docs for the Accessibility
 * domain first: https://chromedevtools.github.io/devtools-protocol/tot/Accessibility/
 */

import type { SensitiveKind } from "../security/sensitive";
import { send } from "./attach";

/** The subset of a CDP AXNode that Sprout uses. Check the real shape in the docs. */
export interface AxNode {
  nodeId: string;
  ignored: boolean;
  role?: { value?: string };
  name?: { value?: string };
  backendDOMNodeId?: number;
  childIds?: string[];
  value?: { value?: unknown };
  properties?: Array<{ name: string; value: { value?: unknown } }>;
}

/** One line of read_page output before it is rendered. */
export interface PageNode {
  depth: number;
  role: string;
  name: string;
  backendDOMNodeId: number;
  /** checked, disabled, expanded, focused... only the ones that are true. */
  states: string[];
  /** Current value of a textbox / combobox / slider, capped. Never shown for a sensitive field. */
  value?: string;
  /** Set by the read pipeline (security/sensitive.ts) when the field holds a secret. */
  sensitive?: SensitiveKind | null;
}

export const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "tab",
  "switch",
  "slider",
  "spinbutton",
]);

/** Roles kept for structure even though they are not clickable. */
export const LANDMARK_ROLES = new Set(["heading", "alert", "dialog", "main", "navigation", "form", "img"]);

/** Roles that open a page-map region (cdp/pagemap.ts). Kept even without a name. */
export const REGION_ROLES = new Set([
  "banner",
  "navigation",
  "search",
  "main",
  "form",
  "complementary",
  "contentinfo",
  "dialog",
  "region",
]);

/** AX properties shown as states when true. */
const STATE_PROPS = new Set(["checked", "disabled", "expanded", "focused", "selected", "required", "pressed", "readonly"]);
const MAX_VALUE = 200;

/** Hard cap on nodes visited, so a 50k node page cannot stall the worker. */
export const MAX_NODES = 3000;

function statesOf(node: AxNode): string[] {
  const out: string[] = [];
  for (const prop of node.properties ?? []) {
    if (!STATE_PROPS.has(prop.name)) continue;
    const v = prop.value?.value;
    if (v === true || v === "true") out.push(prop.name);
    else if (v === "mixed") out.push(`${prop.name}=mixed`);
  }
  return out;
}

export interface Tree {
  nodes: PageNode[];
  /** MAX_NODES was hit: the rest of the page was not read. */
  truncated: boolean;
}

/** Pure half of readTree, exported for tests. */
export function filterTree(all: AxNode[]): Tree {
  const byId = new Map(all.map((n) => [n.nodeId, n]));
  const children = new Set(all.flatMap((n) => n.childIds ?? []));
  const root = all.find((n) => !children.has(n.nodeId));
  if (!root) return { nodes: [], truncated: false };

  const out: PageNode[] = [];
  const stack: Array<[string, number]> = [[root.nodeId, 0]];
  let visited = 0;
  while (stack.length && visited < MAX_NODES) {
    const [id, depth] = stack.pop()!;
    const node = byId.get(id);
    if (!node) continue;
    visited++;
    // Children in reverse so they pop in document order.
    const kids = node.childIds ?? [];
    for (let k = kids.length - 1; k >= 0; k--) stack.push([kids[k], depth + 1]);

    if (node.ignored || typeof node.backendDOMNodeId !== "number") continue;
    const role = String(node.role?.value ?? "");
    const name = String(node.name?.value ?? "").replace(/\s+/g, " ").trim();
    const keep = INTERACTIVE_ROLES.has(role) || REGION_ROLES.has(role) || (LANDMARK_ROLES.has(role) && name !== "");
    if (!keep) continue;

    const pageNode: PageNode = { depth, role, name, backendDOMNodeId: node.backendDOMNodeId, states: statesOf(node) };
    const raw = node.value?.value;
    if (INTERACTIVE_ROLES.has(role) && (typeof raw === "string" || typeof raw === "number") && String(raw) !== "") {
      pageNode.value = String(raw).slice(0, MAX_VALUE);
    }
    out.push(pageNode);
  }
  return { nodes: out, truncated: stack.length > 0 };
}

/**
 * Full AX tree, walked depth first from the root (the node nobody lists as a
 * child), capped at MAX_NODES. Keeps interactive roles, region roles, and
 * named landmarks. Visibility filtering is done later with security/hidden.ts.
 */
export async function readTree(tabId: number): Promise<Tree> {
  await send(tabId, "Accessibility.enable");
  const { nodes } = await send<{ nodes: AxNode[] }>(tabId, "Accessibility.getFullAXTree");
  return filterTree(nodes ?? []);
}
