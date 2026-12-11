/**
 * Ref or point -> the element to act on, verified. Never click blindly: if
 * something covers the target (modal, cookie banner, clickjacking overlay),
 * refuse and name it.
 *
 * Phase 4, step 4.2. How:
 * 1. resolveRef (cdp/refs.ts) -> backendDOMNodeId.
 * 2. DOM.scrollIntoViewIfNeeded, then DOM.getBoxModel -> center of the content quad.
 * 3. DOM.getNodeForLocation at that point (Chrome's own hit test, the page
 *    cannot fake it). The hit node must be the target or inside it.
 * 4. Facts (tag, type, autocomplete, label, form) are read in an isolated
 *    world (cdp/world.ts), where page scripts cannot patch the DOM prototypes.
 */
import { send } from "./attach";
import type { Point } from "./coords";
import { resolveRef } from "./refs";
import { callOn, objectFor } from "./world";

export interface TargetInfo {
  point: Point;
  backendDOMNodeId: number;
  /** Lowercase tag, input type and autocomplete, for the sensitive-field and submit checks. */
  tag: string;
  /** Lowercase `type` attribute (input or button). */
  inputType?: string;
  autocomplete?: string;
  name?: string;
  id?: string;
  /** Visible text, value, or accessible label, capped. For the submit classifier and messages. */
  label: string;
  /** Inside a <form> (or tied to one with form=). */
  inForm: boolean;
  /** The form's resolved action URL, when inForm. */
  formAction?: string;
  /** Every formaction on the form's submit buttons, resolved. fill_credential checks them all. */
  formActions?: string[];
  /** The form holds a password field (fill_credential: username field of a login form). */
  formHasPassword?: boolean;
  /** Origin of the document the element lives in. */
  frameOrigin?: string;
  /** A text-entry control (input that takes text, textarea, contenteditable). */
  editable?: boolean;
}

/** Facts read inside the isolated world. Keep this self-contained: it runs in the page. */
export const FACTS_FN = `function () {
  /*sprout:facts*/
  var el = this;
  var tag = (el.tagName || "").toLowerCase();
  var attr = function (n) { var v = el.getAttribute ? el.getAttribute(n) : null; return v === null ? undefined : v; };
  var type = (attr("type") || "").toLowerCase() || undefined;
  var form = el.form || (el.closest ? el.closest("form") : null);
  if (form && form.tagName !== "FORM") form = null;
  var base = el.ownerDocument.baseURI;
  var abs = function (u) { try { return new URL(u || el.ownerDocument.location.href, base).href; } catch (e) { return ""; } };
  var label = attr("aria-label") || "";
  if (!label && el.labels && el.labels.length) label = el.labels[0].innerText || el.labels[0].textContent || "";
  if (!label && (tag === "input" || tag === "textarea")) label = attr("placeholder") || "";
  if (!label && tag === "input" && (type === "submit" || type === "button" || type === "reset")) label = el.value || "";
  if (!label) label = el.innerText || el.textContent || "";
  var textTypes = ["", "text", "email", "search", "tel", "url", "password", "number", "date", "datetime-local", "month", "week", "time"];
  var editable = (tag === "input" && textTypes.indexOf(type || "") >= 0) || tag === "textarea" || el.isContentEditable === true;
  var out = {
    tag: tag, inputType: type, autocomplete: attr("autocomplete"), name: attr("name"), id: attr("id"),
    label: String(label).replace(/\\s+/g, " ").trim().slice(0, 120),
    inForm: !!form, editable: editable, frameOrigin: el.ownerDocument.location.origin
  };
  if (form) {
    out.formAction = abs(form.getAttribute("action"));
    var acts = [];
    var subs = form.querySelectorAll("[formaction]");
    for (var i = 0; i < subs.length && i < 50; i++) acts.push(abs(subs[i].getAttribute("formaction")));
    out.formActions = acts;
    out.formHasPassword = !!form.querySelector("input[type=password i]");
  }
  return out;
}`;

/** The nearest control that would receive a click on this node (a span inside a button -> the button). */
export const CONTROL_FN = `function () {
  /*sprout:control*/
  var el = this.nodeType === 1 ? this : this.parentElement;
  if (!el || !el.closest) return el;
  return el.closest("button, a[href], input, select, textarea, label, summary, [role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem], [contenteditable=true]") || el;
}`;

/** this === other, or other inside this. */
export const CONTAINS_FN = `function (other) { /*sprout:contains*/ return this === other || (!!this.contains && this.contains(other)); }`;

type Quad = number[];

function center(quad: Quad): Point {
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
}

async function describeTag(tabId: number, backendNodeId: number): Promise<string> {
  try {
    const { node } = await send<{ node: { nodeName?: string; localName?: string } }>(tabId, "DOM.describeNode", { backendNodeId });
    return (node.localName || node.nodeName || "element").toLowerCase();
  } catch {
    return "element";
  }
}

async function factsFor(tabId: number, backendNodeId: number, point: Point): Promise<TargetInfo> {
  const facts = await callOn<Omit<TargetInfo, "point" | "backendDOMNodeId">>(tabId, backendNodeId, FACTS_FN);
  if (!facts || typeof facts.tag !== "string") throw new Error("Could not read the target element.");
  return {
    ...facts,
    label: typeof facts.label === "string" ? facts.label : "",
    inForm: facts.inForm === true,
    point,
    backendDOMNodeId: backendNodeId,
  };
}

/** Facts for a node without a point check (fill_credential's re-check, the focused element). */
export async function describeTarget(tabId: number, backendNodeId: number): Promise<TargetInfo> {
  return factsFor(tabId, backendNodeId, { x: 0, y: 0 });
}

interface ScrollMetrics {
  cssVisualViewport?: { pageX?: number; pageY?: number };
  cssLayoutViewport?: { pageX?: number; pageY?: number };
}

/**
 * How far the page is scrolled, in CSS pixels. Read from CDP, not from the page
 * (window.scrollY is page-controlled).
 */
async function scrollOffset(tabId: number): Promise<Point> {
  const metrics = await send<ScrollMetrics>(tabId, "Page.getLayoutMetrics");
  const vp = metrics?.cssVisualViewport ?? metrics?.cssLayoutViewport;
  const x = Number(vp?.pageX ?? 0);
  const y = Number(vp?.pageY ?? 0);
  return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 };
}

/**
 * Chrome's hit test at a CSS-pixel point in the viewport. DOM.getNodeForLocation
 * takes DOCUMENT pixels (box models and input events use viewport pixels), so the
 * scroll offset is added first (BB-076). Without it every hit test on a scrolled
 * page checked the wrong spot.
 */
async function hitTest(tabId: number, point: Point): Promise<number> {
  const scroll = await scrollOffset(tabId);
  const x = Math.round(point.x);
  const y = Math.round(point.y);
  let hit: { backendNodeId?: number };
  try {
    hit = await send<{ backendNodeId?: number }>(tabId, "DOM.getNodeForLocation", {
      x: Math.round(point.x + scroll.x),
      y: Math.round(point.y + scroll.y),
      includeUserAgentShadowDOM: false,
    });
  } catch (error) {
    if (/no node found/i.test(String(error))) throw new Error(`Nothing is at (${x}, ${y}) in the viewport. Take a new screenshot, or use a ref from read_page or find.`);
    throw error;
  }
  if (typeof hit?.backendNodeId !== "number") throw new Error(`Nothing is at (${x}, ${y}) in the viewport.`);
  return hit.backendNodeId;
}

export async function targetForRef(tabId: number, ref: string): Promise<TargetInfo> {
  const id = resolveRef(tabId, ref);
  await send(tabId, "DOM.scrollIntoViewIfNeeded", { backendNodeId: id }).catch(() => {});
  let model: { model?: { content?: Quad; border?: Quad } };
  try {
    model = await send(tabId, "DOM.getBoxModel", { backendNodeId: id });
  } catch {
    throw new Error(`${ref} has no box on the page (it may be hidden). Call read_page again.`);
  }
  const quad = model.model?.content ?? model.model?.border;
  if (!quad || quad.length < 8) throw new Error(`${ref} has no box on the page (it may be hidden). Call read_page again.`);
  const point = center(quad);

  const hit = await hitTest(tabId, point);
  if (hit !== id) {
    const hitObject = await objectFor(tabId, hit);
    const inside = await callOn<boolean>(tabId, id, CONTAINS_FN, [{ objectId: hitObject }]);
    if (inside !== true) {
      const tag = await describeTag(tabId, hit);
      throw new Error(`Refused: ${ref} is covered by ${tag} (something is on top of it, such as a banner or a dialog). Deal with that first.`);
    }
  }
  return factsFor(tabId, id, point);
}

/** A raw coordinate (CSS pixels): what Chrome hits there, lifted to its control. */
export async function targetForPoint(tabId: number, point: Point): Promise<TargetInfo> {
  const hit = await hitTest(tabId, point);
  const controlObject = await callOn<string>(tabId, hit, CONTROL_FN, [], { returnObject: true });
  let id = hit;
  if (controlObject) {
    const { node } = await send<{ node: { backendNodeId?: number } }>(tabId, "DOM.describeNode", { objectId: controlObject });
    if (typeof node?.backendNodeId === "number") id = node.backendNodeId;
  }
  return factsFor(tabId, id, point);
}
