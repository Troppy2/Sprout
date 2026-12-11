/**
 * Screenshot blur (decided 2026-11-15): every password, one-time-code, and
 * card field is painted over in the screenshot BEFORE it leaves the extension,
 * whether the user or autofill filled it.
 *
 * Painted after capture, on the image, inside the worker: the page cannot
 * race it or remove the cover, and nothing is injected into the page.
 * Solid fill, not a blur filter: a blur can be partly reversed.
 *
 * Phase 4, step 4.9. Tests: tests/unit/blur.test.ts.
 */
import { send } from "../cdp/attach";
import { readPageState, type PageState } from "../cdp/pagemap";
import type { ScanResult } from "./scan";
import { classifyField } from "./sensitive";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Extra pixels around each field so a focus ring or a show-password eye is covered too. */
export const BLUR_PADDING = 6;

/**
 * Raster colors for the cover. A canvas cannot read CSS variables, so these
 * mirror styles/tokens.css: --green-deep (fill) and --green-lightest (label).
 */
const COVER_FILL = "rgb(79, 95, 58)";
const COVER_TEXT = "rgb(233, 245, 219)";

type Quad = number[];

function bbox(q: Quad): Box {
  const xs = [q[0], q[2], q[4], q[6]];
  const ys = [q[1], q[3], q[5], q[7]];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** Pure: elements the scan flagged. A screenshot covers them whenever the read strips them. */
export function flaggedIds(scan: ScanResult): number[] {
  const ids = scan.signals.map((s) => s.backendNodeId).filter((id): id is number => typeof id === "number" && id > 0);
  return [...new Set(ids)];
}

/** Pure: the backend ids a screenshot must cover. */
export function sensitiveIds(state: Pick<PageState, "nodes" | "facts">): number[] {
  const ids = new Set<number>();
  for (const n of state.nodes) if (n.sensitive) ids.add(n.backendDOMNodeId);
  for (const [id, f] of state.facts.fields) if (classifyField(f)) ids.add(id);
  for (const f of state.facts.frames ?? []) if (f.cover) ids.add(f.backendNodeId);
  return [...ids];
}

/**
 * Every sensitive field in the viewport (the AX label and the DOM attributes
 * both count), plus iframes Sprout cannot see into, as CSS-pixel boxes of the
 * viewport. Pass the read the caller already made to save a second one.
 */
export async function sensitiveBoxes(tabId: number, state?: Pick<PageState, "nodes" | "facts">, extra: number[] = []): Promise<Box[]> {
  const s = state ?? (await readPageState(tabId));
  const ids = [...new Set([...sensitiveIds(s), ...extra])];
  if (ids.length === 0) return [];
  const metrics = await send<{ cssVisualViewport?: { clientWidth: number; clientHeight: number } }>(tabId, "Page.getLayoutMetrics");
  const vw = metrics.cssVisualViewport?.clientWidth ?? Infinity;
  const vh = metrics.cssVisualViewport?.clientHeight ?? Infinity;
  const boxes: Box[] = [];
  for (const id of ids) {
    let model: { model?: { border?: Quad } };
    try {
      model = await send(tabId, "DOM.getBoxModel", { backendNodeId: id });
    } catch {
      continue; // no layout box: not drawn, nothing to cover
    }
    if (!model.model?.border || model.model.border.length < 8) continue;
    const b = bbox(model.model.border);
    if (b.x + b.width < 0 || b.y + b.height < 0 || b.x > vw || b.y > vh) continue;
    boxes.push(b);
  }
  return boxes;
}

/** Pure: a CSS-pixel box -> image pixels, padded and clamped to the image. */
export function toImageBox(b: Box, scale: number, imgW: number, imgH: number): Box {
  const x = Math.max(0, Math.floor((b.x - BLUR_PADDING) * scale));
  const y = Math.max(0, Math.floor((b.y - BLUR_PADDING) * scale));
  const right = Math.min(imgW, Math.ceil((b.x + b.width + BLUR_PADDING) * scale));
  const bottom = Math.min(imgH, Math.ceil((b.y + b.height + BLUR_PADDING) * scale));
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

/**
 * Decodes the JPEG (createImageBitmap on a Blob), draws it on an
 * OffscreenCanvas, fills each box (scaled, padded) with a solid color and a
 * small "hidden" label, re-encodes as JPEG quality 0.7, returns base64.
 */
export async function coverBoxes(jpegBase64: string, boxes: Box[], scale: number): Promise<string> {
  const bytes = Uint8Array.from(atob(jpegBase64), (c) => c.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const g = canvas.getContext("2d");
  if (!g) throw new Error("Sprout could not cover sensitive fields in the screenshot, so it was not sent.");
  g.drawImage(bitmap, 0, 0);
  bitmap.close?.();
  for (const b of boxes) {
    const r = toImageBox(b, scale, canvas.width, canvas.height);
    if (r.width <= 0 || r.height <= 0) continue;
    g.fillStyle = COVER_FILL;
    g.fillRect(r.x, r.y, r.width, r.height);
    if (r.height >= 12 && r.width >= 40) {
      g.fillStyle = COVER_TEXT;
      g.font = `${Math.min(14, Math.floor(r.height * 0.6))}px sans-serif`;
      g.textBaseline = "middle";
      g.fillText("hidden", r.x + 6, r.y + r.height / 2);
    }
  }
  const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.7 });
  const out = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < out.length; i += 0x8000) bin += String.fromCharCode(...out.subarray(i, i + 0x8000));
  return btoa(bin);
}
