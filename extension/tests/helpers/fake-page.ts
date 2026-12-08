/**
 * Builds the two CDP answers read_page needs (Accessibility.getFullAXTree and
 * DOMSnapshot.captureSnapshot) from one element tree, so tests describe a page
 * once. Element ids double as backendNodeIds in both answers, like Chrome.
 */
import type { FakeChrome } from "./fake-chrome";

export interface El {
  tag: string;
  /** AX role; omit for elements the AX tree ignores. */
  role?: string;
  /** Accessible name; defaults to `text`. */
  name?: string;
  /** One text child. */
  text?: string;
  value?: string;
  attrs?: Record<string, string>;
  style?: Record<string, string>;
  /** [x, y, w, h]; null = no layout box (display:none). Defaults to a visible box. */
  box?: number[] | null;
  kids?: El[];
}

/** Same order as SNAPSHOT_STYLES in src/security/hidden.ts (that module needs chrome at load). */
const SNAPSHOT_STYLES = ["display", "visibility", "opacity", "font-size", "color", "background-color", "clip-path", "position", "overflow-x", "overflow-y"];

const BASE: Record<string, string> = {
  display: "block",
  visibility: "visible",
  opacity: "1",
  "font-size": "16px",
  color: "rgb(0, 0, 0)",
  "background-color": "rgba(0, 0, 0, 0)",
  "clip-path": "none",
  position: "static",
  "overflow-x": "visible",
  "overflow-y": "visible",
};

export function buildPage(body: El[], url = "http://127.0.0.1:8787/shop.html") {
  const strings: string[] = [];
  const s = (v: string) => {
    const i = strings.indexOf(v);
    return i >= 0 ? i : strings.push(v) - 1;
  };
  const nodes = { parentIndex: [] as number[], nodeType: [] as number[], nodeName: [] as number[], nodeValue: [] as number[], backendNodeId: [] as number[], attributes: [] as number[][] };
  const layout = { nodeIndex: [] as number[], styles: [] as number[][], bounds: [] as number[][] };
  const ax: any[] = [{ nodeId: "ax-root", ignored: false, role: { value: "RootWebArea" }, backendDOMNodeId: 1, childIds: [] }];
  let y = 0;

  const addNode = (parent: number, type: number, name: string, value: string | null, attrs: Record<string, string>, style: Record<string, string>, box: number[] | null) => {
    const i = nodes.backendNodeId.length;
    nodes.parentIndex.push(parent);
    nodes.nodeType.push(type);
    nodes.nodeName.push(s(name));
    nodes.nodeValue.push(value === null ? -1 : s(value));
    nodes.backendNodeId.push(1 + i);
    nodes.attributes.push(Object.entries(attrs).flatMap(([k, v]) => [s(k), s(v)]));
    if (box) {
      layout.nodeIndex.push(i);
      layout.styles.push(SNAPSHOT_STYLES.map((k) => s({ ...BASE, ...style }[k] ?? "")));
      layout.bounds.push(box);
    }
    return i;
  };

  addNode(-1, 1, "BODY", null, {}, { "background-color": "rgb(255, 255, 255)" }, [0, 0, 1280, 3000]);

  const walk = (els: El[], parent: number, axParent: any, inheritedBox: boolean) => {
    for (const el of els) {
      const hasBox = inheritedBox && el.box !== null;
      const box = hasBox ? (el.box ?? [10, (y += 30), 300, 24]) : null;
      const i = addNode(parent, 1, el.tag.toUpperCase(), null, el.attrs ?? {}, el.style ?? {}, box);
      let axHere = axParent;
      if (el.role && hasBox) {
        const node = {
          nodeId: `ax-${i}`,
          ignored: false,
          role: { value: el.role },
          name: { value: el.name ?? el.text ?? "" },
          backendDOMNodeId: 1 + i,
          childIds: [] as string[],
          ...(el.value !== undefined ? { value: { value: el.value } } : {}),
        };
        ax.push(node);
        axParent.childIds.push(node.nodeId);
        axHere = node;
      }
      if (el.text !== undefined) addNode(i, 3, "#text", el.text, {}, el.style ?? {}, box);
      walk(el.kids ?? [], i, axHere, hasBox);
    }
  };
  walk(body, 0, ax[0], true);

  return {
    ax,
    snapshot: {
      strings,
      documents: [{ documentURL: s(url), contentWidth: 1280, contentHeight: 3000, nodes, layout }],
    },
  };
}

/** Installs the page as the answer for every tab. */
export function servePage(fake: FakeChrome, body: El[], url?: string): void {
  const page = buildPage(body, url);
  fake.cdp.set("Accessibility.getFullAXTree", () => ({ nodes: page.ax }));
  fake.cdp.set("DOMSnapshot.captureSnapshot", () => page.snapshot);
}
