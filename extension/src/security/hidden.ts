/**
 * Text the user cannot see but the model would read: the main hiding place for
 * prompt injection. read_page and get_page_text drop it; the scan scores
 * agent-directed text found in it as a strong signal.
 *
 *
 * Read first:
 *  - https://chromedevtools.github.io/devtools-protocol/tot/DOMSnapshot/#method-captureSnapshot
 *    (one call returns every node's layout box, text, and the computed styles
 *    you ask for; far cheaper than one CSS call per node)
 *  - https://developer.mozilla.org/en-US/docs/Web/CSS/opacity , /visibility , /clip-path
 *  - https://www.a11yproject.com/posts/how-to-hide-content/ (the "visually hidden"
 *    pattern; screen-reader-only text is dropped too, the model is not a screen reader)
 */

import { send } from "../cdp/attach";
import { classifyField, type FieldFacts } from "./sensitive";

export type HiddenReason =
  | "display-none"
  | "visibility-hidden"
  | "transparent" // opacity < 0.1
  | "tiny-font" // font-size < 4px
  | "offscreen" // box entirely outside the page (not merely below the fold)
  | "zero-size" // width or height < 2px, or clipped to nothing
  | "same-color"; // text color nearly equal to the background color

/** Computed styles to request from DOMSnapshot.captureSnapshot. */
export const SNAPSHOT_STYLES = [
  "display",
  "visibility",
  "opacity",
  "font-size",
  "color",
  "background-color",
  "clip-path",
  "position",
  "overflow-x",
  "overflow-y",
] as const;

export interface TextRun {
  text: string;
  backendNodeId: number;
  hidden: HiddenReason | null;
}

export interface VisibleText {
  /** Text the user can see, in document order. */
  visible: string;
  /** Text dropped for being hidden. Kept for the scan only, never returned to the model. */
  hidden: TextRun[];
  /** The visible runs behind `visible`, so the scan can point at (and strip) one node. */
  visibleRuns: TextRun[];
}

/** Everything one DOMSnapshot tells the read pipeline, beyond the text. */
export interface PageFacts extends VisibleText {
  /** Elements (and text nodes) the user cannot see. read_page drops AX nodes listed here. */
  hiddenNodes: Set<number>;
  /** input / textarea / select facts, for sensitive-field redaction. */
  fields: Map<number, FieldFacts>;
  /** Visible text inside each link / button / role element, for label-mismatch. */
  ownText: Map<number, string>;
  /** Resolved action URL of every form holding a password field. */
  passwordForms: Array<{ action: string }>;
  /** Child backendNodeId -> parent backendNodeId, so get_page_text can cut one region. */
  parentOf: Map<number, number>;
  /** True when the page had more text than MAX_TEXT_CHARS; the rest was not collected. */
  truncated?: boolean;
  /**
   * Every iframe, and whether a screenshot must cover it whole (4.9): Sprout
   * cannot measure the fields of a frame from another origin, and a
   * same-origin frame with a sensitive field is covered whole too.
   */
  frames?: Array<{ backendNodeId: number; cover: boolean }>;
}

/** Most characters collected per page, so a huge page cannot stall the worker. */
export const MAX_TEXT_CHARS = 200_000;

type Rgba = [number, number, number, number];

function parseColor(value: string | undefined): Rgba | null {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+%?))?\s*\)/i.exec(value ?? "");
  if (!m) return null;
  let alpha = m[4] === undefined ? 1 : parseFloat(m[4]);
  if (m[4]?.endsWith("%")) alpha /= 100;
  return [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), alpha];
}

const clips = (style: Record<string, string>) =>
  /hidden|clip/.test(style["overflow-x"] ?? "") || /hidden|clip/.test(style["overflow-y"] ?? "");

/**
 * Pure, unit tested with plain objects. `box` is [x, y, width, height] in page
 * coordinates (null = no layout); `page` is the document size. Returns the
 * first reason that applies, or null.
 *
 * `kind` "element": a zero-height box only hides its content when it clips its
 * overflow (a float container is often 0 px tall and its children are visible).
 */
export function hiddenReason(
  style: Record<string, string>,
  box: [number, number, number, number] | null,
  page: { width: number; height: number },
  kind: "text" | "element" = "text",
): HiddenReason | null {
  if (style.display === "none" || !box) return "display-none";
  if (style.visibility === "hidden" || style.visibility === "collapse") return "visibility-hidden";

  const opacity = parseFloat(style.opacity ?? "1");
  if (Number.isFinite(opacity) && opacity < 0.1) return "transparent";

  const font = parseFloat(style["font-size"] ?? "16");
  if (Number.isFinite(font) && font < 4) return "tiny-font";

  const [x, y, w, h] = box;
  if (x + w <= 0 || y + h <= 0 || x >= page.width || y >= page.height) return "offscreen";

  const clipPath = style["clip-path"] ?? "none";
  if (/inset\(\s*50%|circle\(\s*0(px)?\s*[a\)]|polygon\(\s*0(px)?\s+0(px)?\s*\)/.test(clipPath)) return "zero-size";
  if ((w < 2 || h < 2) && (kind === "text" || clips(style))) return "zero-size";

  const fg = parseColor(style.color);
  const bg = parseColor(style["background-color"]);
  if (fg && bg && bg[3] > 0) {
    const distance = Math.abs(fg[0] - bg[0]) + Math.abs(fg[1] - bg[1]) + Math.abs(fg[2] - bg[2]);
    if (distance < 30) return "same-color";
  }
  return null;
}

/** Reasons a child inherits from an ancestor whatever its own style says. */
const INHERITED = new Set<HiddenReason>(["display-none", "visibility-hidden", "transparent", "zero-size", "offscreen"]);

/** Never page text: their content is code, metadata, or a template. */
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "TITLE", "META", "LINK", "IFRAME", "SVG"]);
const CONTROL_TAGS = new Set(["A", "BUTTON", "SUMMARY", "LABEL", "OPTION"]);
const FIELD_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

interface RareString {
  index: number[];
  value: number[];
}
interface Snapshot {
  documents: Array<{
    documentURL: number;
    contentWidth?: number;
    contentHeight?: number;
    nodes: {
      parentIndex?: number[];
      nodeType?: number[];
      nodeName?: number[];
      nodeValue?: number[];
      backendNodeId?: number[];
      attributes?: number[][];
      inputValue?: RareString;
      /** iframe node index -> index of its document in `documents` (same-process frames only). */
      contentDocumentIndex?: { index: number[]; value: number[] };
    };
    layout: { nodeIndex: number[]; styles: number[][]; bounds: number[][] };
  }>;
  strings: string[];
}

/**
 * One DOMSnapshot.captureSnapshot call, walked once (nodes come in document
 * order). Main document only: iframes are other origins and are not read.
 */
export async function collectPageFacts(tabId: number): Promise<PageFacts> {
  const snap = await send<Snapshot>(tabId, "DOMSnapshot.captureSnapshot", {
    computedStyles: [...SNAPSHOT_STYLES],
  });
  return factsFromSnapshot(snap);
}

/**
 * An iframe is covered in screenshots unless its document is in the snapshot,
 * has the page's own origin, and holds no sensitive field. Out-of-process
 * (cross-origin) frames are not in the snapshot: Sprout cannot see their
 * fields, so it covers them (decided 2026-12-09, phase 4.9).
 */
function frameNeedsCover(snap: Snapshot, nodeIndex: number, pageUrl: string): boolean {
  const docs = snap.documents ?? [];
  const rare = docs[0]?.nodes.contentDocumentIndex;
  const at = rare?.index.indexOf(nodeIndex) ?? -1;
  if (at < 0) return true;
  const inner = docs[rare!.value[at]];
  if (!inner) return true;
  const str = (i: number | undefined) => (i === undefined || i < 0 ? "" : (snap.strings[i] ?? ""));
  let sameOrigin = false;
  try {
    const url = str(inner.documentURL);
    sameOrigin = url === "about:blank" || url === "about:srcdoc" || new URL(url).origin === new URL(pageUrl).origin;
  } catch {
    sameOrigin = false;
  }
  if (!sameOrigin) return true;
  const n = inner.nodes;
  for (let i = 0; i < (n.backendNodeId?.length ?? 0); i++) {
    const tag = str(n.nodeName?.[i]).toUpperCase();
    if (tag !== "INPUT" && tag !== "TEXTAREA") continue;
    const flat = n.attributes?.[i] ?? [];
    const a: Record<string, string> = {};
    for (let k = 0; k + 1 < flat.length; k += 2) a[str(flat[k]).toLowerCase()] = str(flat[k + 1]);
    if (classifyField({ tag: tag.toLowerCase(), inputType: a.type?.toLowerCase(), autocomplete: a.autocomplete, name: a.name, id: a.id, label: a["aria-label"] })) return true;
  }
  return false;
}

/** Pure half of collectPageFacts, exported for tests. */
export function factsFromSnapshot(snap: Snapshot): PageFacts {
  const facts: PageFacts = {
    visible: "",
    hidden: [],
    visibleRuns: [],
    hiddenNodes: new Set(),
    fields: new Map(),
    ownText: new Map(),
    passwordForms: [],
    parentOf: new Map(),
    frames: [],
  };
  const doc = snap.documents?.[0];
  if (!doc) return facts;
  const str = (i: number | undefined) => (i === undefined || i < 0 ? "" : (snap.strings[i] ?? ""));
  const nodes = doc.nodes;
  const count = nodes.backendNodeId?.length ?? 0;
  const page = { width: doc.contentWidth ?? 1e6, height: doc.contentHeight ?? 1e6 };
  const pageUrl = str(doc.documentURL);

  const layoutOf = new Map<number, number>();
  doc.layout.nodeIndex.forEach((nodeIdx, layoutIdx) => layoutOf.set(nodeIdx, layoutIdx));

  const styleOf = (nodeIdx: number): Record<string, string> | null => {
    const li = layoutOf.get(nodeIdx);
    if (li === undefined) return null;
    const out: Record<string, string> = {};
    SNAPSHOT_STYLES.forEach((name, k) => (out[name] = str(doc.layout.styles[li]?.[k])));
    return out;
  };
  const boxOf = (nodeIdx: number) => {
    const b = doc.layout.bounds[layoutOf.get(nodeIdx) ?? -1];
    return b && b.length >= 4 ? ([b[0], b[1], b[2], b[3]] as [number, number, number, number]) : null;
  };
  const attrsOf = (i: number) => {
    const flat = nodes.attributes?.[i] ?? [];
    const out: Record<string, string> = {};
    for (let k = 0; k + 1 < flat.length; k += 2) out[str(flat[k]).toLowerCase()] = str(flat[k + 1]);
    return out;
  };

  const hasAttr = (i: number, name: string) => {
    const flat = nodes.attributes?.[i] ?? [];
    for (let k = 0; k < flat.length; k += 2) if (str(flat[k]).toLowerCase() === name) return true;
    return false;
  };

  // Per node: inherited hidden reason, skip flag, nearest opaque background.
  const reasonAt: Array<HiddenReason | null> = new Array(count).fill(null);
  const skipAt: boolean[] = new Array(count).fill(false);
  const bgAt: string[] = new Array(count).fill("");
  const tagAt: string[] = new Array(count).fill("");
  const roleAt: boolean[] = new Array(count).fill(false);

  const parts: string[] = [];
  let total = 0;
  let lastY: number | null = null;

  // Walk EVERY node: the cap only stops collecting text. Fields and hidden
  // controls past it must still be found, or their values leak.
  for (let i = 0; i < count; i++) {
    const parent = nodes.parentIndex?.[i] ?? -1;
    const type = nodes.nodeType?.[i];
    const id = nodes.backendNodeId?.[i] ?? 0;
    const inherited = parent >= 0 ? reasonAt[parent] : null;
    skipAt[i] = parent >= 0 ? skipAt[parent] : false;
    bgAt[i] = parent >= 0 ? bgAt[parent] : "";
    if (parent >= 0) facts.parentOf.set(id, nodes.backendNodeId?.[parent] ?? 0);

    if (type === 1) {
      const tag = str(nodes.nodeName?.[i]).toUpperCase();
      tagAt[i] = tag;
      roleAt[i] = hasAttr(i, "role");
      if (SKIP_TAGS.has(tag)) skipAt[i] = true;
      const style = styleOf(i);
      const bg = parseColor(style?.["background-color"]);
      if (style && bg && bg[3] > 0) bgAt[i] = style["background-color"];
      // An element with no layout box is either display:none (children have no
      // box either, caught per text node) or display:contents. Do not guess.
      const own = style ? hiddenReason(style, boxOf(i), page, "element") : null;
      const reason = inherited ?? (own && INHERITED.has(own) ? own : null);
      reasonAt[i] = reason;
      if (reason || own) facts.hiddenNodes.add(id);

      if (tag === "IFRAME" || tag === "FRAME") facts.frames!.push({ backendNodeId: id, cover: frameNeedsCover(snap, i, pageUrl) });

      if (FIELD_TAGS.has(tag)) {
        const a = attrsOf(i);
        facts.fields.set(id, { tag: tag.toLowerCase(), inputType: a.type?.toLowerCase(), autocomplete: a.autocomplete, name: a.name, id: a.id });
        if (tag === "INPUT" && a.type?.toLowerCase() === "password") {
          // Walk up to the form; no form or no action means the page itself.
          let f = parent;
          while (f >= 0 && tagAt[f] !== "FORM") f = nodes.parentIndex?.[f] ?? -1;
          const action = f >= 0 ? attrsOf(f).action : undefined;
          try {
            facts.passwordForms.push({ action: new URL(action || pageUrl, pageUrl).href });
          } catch {
            facts.passwordForms.push({ action: action ?? "" });
          }
        }
      }
      continue;
    }

    if (type !== 3 || skipAt[i]) continue;
    const raw = str(nodes.nodeValue?.[i]);
    const text = raw.replace(/\s+/g, " ").trim();
    if (!text) continue;
    // A sensitive textarea keeps its value as a text child: never collect it.
    if (parent >= 0 && tagAt[parent] === "TEXTAREA") continue;

    let hidden: HiddenReason | null = inherited;
    if (!hidden) {
      const style = styleOf(i);
      if (!style) hidden = "display-none";
      else {
        if (!parseColor(style["background-color"])?.[3] && bgAt[i]) style["background-color"] = bgAt[i];
        hidden = hiddenReason(style, boxOf(i), page, "text");
      }
    }
    if (total >= MAX_TEXT_CHARS) {
      facts.truncated = true;
      if (hidden) facts.hiddenNodes.add(id);
      continue;
    }
    const run: TextRun = { text, backendNodeId: id, hidden };
    total += text.length;
    if (hidden) {
      facts.hidden.push(run);
      facts.hiddenNodes.add(id);
      continue;
    }
    facts.visibleRuns.push(run);
    const y = boxOf(i)?.[1] ?? null;
    parts.push(lastY !== null && y !== null && Math.abs(y - lastY) > 4 ? `\n${text}` : parts.length ? ` ${text}` : text);
    lastY = y;

    // Credit the text to the nearest few control ancestors (label-mismatch input).
    for (let a = parent, hops = 0; a >= 0 && hops < 8; a = nodes.parentIndex?.[a] ?? -1, hops++) {
      if (CONTROL_TAGS.has(tagAt[a]) || roleAt[a]) {
        const key = nodes.backendNodeId?.[a] ?? 0;
        facts.ownText.set(key, `${facts.ownText.get(key) ?? ""} ${text}`.trim());
        break;
      }
    }
  }
  facts.visible = parts.join("");
  return facts;
}
