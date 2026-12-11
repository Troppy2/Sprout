/**
 * A small DOM behind the CDP calls phase 4 makes (targets, input, isolated
 * worlds), built from the same El tree as fake-page.ts so read_page, the diff
 * and the DOM agree on backend ids. Elements later in document order sit on
 * top for the hit test, so a "cover" div after a button covers it.
 */
import type { FakeChrome } from "./fake-chrome";
import { buildPage, type El } from "./fake-page";

export interface DomNode {
  id: number;
  tag: string;
  type: number;
  parent: number | null;
  attrs: Record<string, string>;
  text: string;
  box: number[] | null;
  /** AX name, when the element has a role. */
  axName?: string;
}

export interface FakeDom {
  nodes: Map<number, DomNode>;
  /** Mouse and key events in order: "click:<id>", "key:Enter", "text:hello", "wheel:0,300". */
  events: string[];
  focused: number | null;
  /** The overlay is on the page, so the agent cursor script answers true. */
  overlayUp: boolean;
  /** The cursor script throws (page broke the isolated world, or similar). */
  overlayBroken: boolean;
  /** backend id of the element whose `id` attribute is domId. */
  byId: (domId: string) => number;
  /** Swap the page (same structure keeps the same ids). */
  serve: (body: El[]) => void;
  /** Called after a click lands on an element (by backend id). */
  onClick?: (id: number) => void;
  /** Called after each insertText. */
  onText?: (text: string) => void;
  /** Called after a key down. */
  onKey?: (key: string) => void;
}

const CONTROL_TAGS = new Set(["button", "a", "input", "select", "textarea", "label", "summary"]);
const TEXT_TYPES = ["", "text", "email", "search", "tel", "url", "password", "number"];

export function installDom(fake: FakeChrome, body: El[], url = "http://127.0.0.1:8787/form.html"): FakeDom {
  const dom: FakeDom = {
    nodes: new Map(),
    events: [],
    focused: null,
    overlayUp: true,
    overlayBroken: false,
    byId: (domId) => {
      for (const n of dom.nodes.values()) if (n.attrs.id === domId) return n.id;
      throw new Error(`fake dom: no #${domId}`);
    },
    serve: (next) => load(next),
  };

  function load(els: El[]) {
    const page = buildPage(els, url);
    fake.cdp.set("Accessibility.getFullAXTree", () => ({ nodes: page.ax }));
    fake.cdp.set("DOMSnapshot.captureSnapshot", () => page.snapshot);
    const doc = page.snapshot.documents[0];
    const str = (i: number) => (i < 0 ? "" : page.snapshot.strings[i]);
    const boxAt = new Map<number, number[]>();
    doc.layout.nodeIndex.forEach((ni: number, li: number) => boxAt.set(ni, doc.layout.bounds[li]));
    const axName = new Map<number, string>();
    for (const n of page.ax) if (typeof n.backendDOMNodeId === "number") axName.set(n.backendDOMNodeId, n.name?.value ?? "");
    dom.nodes.clear();
    doc.nodes.backendNodeId.forEach((id: number, i: number) => {
      const flat = doc.nodes.attributes[i];
      const attrs: Record<string, string> = {};
      for (let k = 0; k + 1 < flat.length; k += 2) attrs[str(flat[k])] = str(flat[k + 1]);
      const parentIndex = doc.nodes.parentIndex[i];
      dom.nodes.set(id, {
        id,
        tag: str(doc.nodes.nodeName[i]).toLowerCase(),
        type: doc.nodes.nodeType[i],
        parent: parentIndex >= 0 ? doc.nodes.backendNodeId[parentIndex] : null,
        attrs,
        text: str(doc.nodes.nodeValue[i]),
        box: boxAt.get(i) ?? null,
        axName: axName.get(id),
      });
    });
  }
  load(body);

  const node = (id: number) => {
    const n = dom.nodes.get(id);
    if (!n) throw new Error(`No node with given id found (${id})`);
    return n;
  };
  const ancestors = function* (id: number) {
    for (let cur: number | null = id; cur !== null; cur = dom.nodes.get(cur)?.parent ?? null) yield node(cur);
  };
  const textOf = (id: number): string =>
    [...dom.nodes.values()].filter((n) => n.type === 3 && [...ancestors(n.id)].some((a) => a.id === id)).map((n) => n.text).join(" ");
  const objectId = (id: number) => `obj-${id}`;
  const idOf = (objectId: string) => Number(objectId.replace("obj-", ""));
  const hit = (x: number, y: number) => {
    let found: number | null = null;
    for (const n of dom.nodes.values()) {
      if (n.type !== 1 || !n.box || n.tag === "body") continue;
      const [bx, by, bw, bh] = n.box;
      if (x >= bx && x <= bx + bw && y >= by && y <= by + bh) found = n.id;
    }
    return found;
  };
  const control = (id: number) => {
    for (const a of ancestors(id)) if (a.type === 1 && (CONTROL_TAGS.has(a.tag) || a.attrs.role)) return a.id;
    return id;
  };
  const facts = (id: number) => {
    const n = node(id);
    const type = n.attrs.type?.toLowerCase();
    const form = [...ancestors(id)].find((a) => a.tag === "form");
    const abs = (u?: string) => new URL(u || url, url).href;
    const label = n.attrs["aria-label"] || n.axName || textOf(id) || n.attrs.value || "";
    return {
      tag: n.tag,
      inputType: type,
      autocomplete: n.attrs.autocomplete,
      name: n.attrs.name,
      id: n.attrs.id,
      label,
      inForm: !!form,
      editable: (n.tag === "input" && TEXT_TYPES.includes(type ?? "")) || n.tag === "textarea",
      frameOrigin: new URL(url).origin,
      ...(form
        ? {
            formAction: abs(form.attrs.action),
            formActions: [...dom.nodes.values()].filter((d) => d.attrs.formaction && [...ancestors(d.id)].includes(form)).map((d) => abs(d.attrs.formaction)),
            formHasPassword: [...dom.nodes.values()].some((d) => d.tag === "input" && d.attrs.type === "password" && [...ancestors(d.id)].includes(form)),
          }
        : {}),
    };
  };
  const focusable = (id: number) => {
    const n = node(id);
    return n.tag === "input" || n.tag === "textarea" || n.tag === "select" || n.tag === "button" || n.tag === "a";
  };

  const set = (method: string, fn: (tabId: number, p: Record<string, any>) => unknown) => fake.cdp.set(method, fn);
  set("Page.getFrameTree", () => ({ frameTree: { frame: { id: "main", url } } }));
  set("Page.createIsolatedWorld", () => ({ executionContextId: 77 }));
  set("DOM.resolveNode", (_t, p) => {
    node(p.backendNodeId);
    return { object: { objectId: objectId(p.backendNodeId) } };
  });
  set("DOM.describeNode", (_t, p) => {
    const id = p.objectId ? idOf(p.objectId) : p.backendNodeId;
    const n = node(id);
    return { node: { backendNodeId: id, nodeName: n.tag.toUpperCase(), localName: n.tag } };
  });
  set("DOM.scrollIntoViewIfNeeded", () => ({}));
  set("DOM.focus", (_t, p) => {
    dom.focused = p.backendNodeId;
    return {};
  });
  set("DOM.getBoxModel", (_t, p) => {
    const n = node(p.backendNodeId);
    if (!n.box) throw new Error("Could not compute box model.");
    // Boxes are stored in document pixels; Chrome reports the box model in viewport pixels.
    const [x, y, w, h] = [n.box[0] - fake.layout.scrollX, n.box[1] - fake.layout.scrollY, n.box[2], n.box[3]];
    const quad = [x, y, x + w, y, x + w, y + h, x, y + h];
    return { model: { content: quad, border: quad, width: w, height: h } };
  });
  set("DOM.getNodeForLocation", (_t, p) => {
    // Like Chrome: DOCUMENT pixels, and only what is inside the viewport can be hit.
    const { scrollX, scrollY, cssWidth, cssHeight } = fake.layout;
    const visible = p.x >= scrollX && p.x <= scrollX + cssWidth && p.y >= scrollY && p.y <= scrollY + cssHeight;
    const id = visible ? hit(p.x, p.y) : null;
    if (id === null) throw new Error("No node found at given location");
    return { backendNodeId: id, frameId: "main" };
  });
  set("Runtime.callFunctionOn", (_t, p) => {
    const id = idOf(p.objectId);
    const fn: string = p.functionDeclaration;
    if (fn.includes("sprout:facts")) return { result: { value: facts(id) } };
    if (fn.includes("sprout:control")) return { result: { objectId: objectId(control(id)) } };
    if (fn.includes("sprout:contains")) {
      const other = idOf(p.arguments[0].objectId);
      return { result: { value: [...ancestors(other)].some((a) => a.id === id) } };
    }
    if (fn.includes("sprout:clear")) return { result: { value: true } };
    throw new Error(`fake dom: unknown function ${fn.slice(0, 40)}`);
  });
  set("Runtime.evaluate", (_t, p) => {
    if (String(p.expression).includes("sprout:active")) {
      return { result: dom.focused === null ? { value: null } : { objectId: objectId(dom.focused) } };
    }
    if (String(p.expression).includes("sprout:overlay-cursor")) {
      // The cursor script ends with (x, y, click, glideMs).
      const m = /\)\(([-\d.]+), ([-\d.]+), (true|false), \d+\)$/.exec(String(p.expression));
      dom.events.push(`cursor:${m?.[1]},${m?.[2]}${m?.[3] === "true" ? ":click" : ""}`);
      if (dom.overlayBroken) throw new Error("overlay script failed");
      return { result: { value: dom.overlayUp } };
    }
    throw new Error(`fake dom: unknown expression ${String(p.expression).slice(0, 40)}`);
  });
  set("Input.dispatchMouseEvent", (_t, p) => {
    if (p.type === "mouseWheel") dom.events.push(`wheel:${p.deltaX},${p.deltaY}`);
    if (p.type === "mousePressed") {
      // Input events are in viewport pixels.
      const id = hit(p.x + fake.layout.scrollX, p.y + fake.layout.scrollY);
      if (id !== null) {
        const target = control(id);
        dom.events.push(`${p.button === "right" ? "rightclick" : "click"}:${target}${p.clickCount === 2 ? ":2" : ""}`);
        if (focusable(target)) dom.focused = target;
        if (p.clickCount === 1) dom.onClick?.(target);
      }
    }
    return {};
  });
  set("Input.insertText", (_t, p) => {
    dom.events.push(`text:${p.text}`);
    dom.onText?.(p.text);
    return {};
  });
  set("Input.dispatchKeyEvent", (_t, p) => {
    if (p.type === "keyDown" || p.type === "rawKeyDown") {
      dom.events.push(`key:${p.modifiers ? `${p.modifiers}+` : ""}${p.key}`);
      dom.onKey?.(p.key);
    }
    return {};
  });
  return dom;
}
