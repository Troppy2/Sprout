/**
 * Trusted input through CDP (Input domain): the page sees isTrusted events,
 * the same as a real mouse and keyboard. INV-3: only runAction
 * (tools/computer.ts) and fill_credential call this file, after the gate, the
 * halt check, the sensitive check and the submit check have passed.
 *
 * Phase 4, steps 4.3 and 4.4. Every event is awaited before the next one, so
 * a press can never overtake the move before it.
 */
import { send } from "./attach";
import type { Point } from "./coords";
import { parseKeys } from "./keys";

export type MouseButton = "left" | "right";

const mouse = (tabId: number, params: Record<string, unknown>) => send(tabId, "Input.dispatchMouseEvent", params);

/** mouseMoved, then mousePressed + mouseReleased (twice for a double click). */
export async function click(tabId: number, at: Point, button: MouseButton, clickCount: 1 | 2): Promise<void> {
  await mouse(tabId, { type: "mouseMoved", x: at.x, y: at.y });
  for (let n = 1; n <= clickCount; n++) {
    await mouse(tabId, { type: "mousePressed", x: at.x, y: at.y, button, clickCount: n });
    await mouse(tabId, { type: "mouseReleased", x: at.x, y: at.y, button, clickCount: n });
  }
}

/** One mouseWheel at the point. Positive deltaY scrolls down. */
export async function wheel(tabId: number, at: Point, deltaX: number, deltaY: number): Promise<void> {
  await mouse(tabId, { type: "mouseWheel", x: at.x, y: at.y, deltaX, deltaY });
}

/** Input.insertText. The caller has already focused the field. */
export async function insertText(tabId: number, text: string): Promise<void> {
  await send(tabId, "Input.insertText", { text });
}

/**
 * "Enter", "Tab", "ctrl+a", "shift+Tab", or a sequence "ctrl+a Delete"
 * (cdp/keys.ts parses; unknown keys throw before anything is sent). A key that
 * types a character is a keyDown with text; others are rawKeyDown, like Chrome.
 */
export async function pressKey(tabId: number, combo: string): Promise<void> {
  for (const k of parseKeys(combo)) {
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode, modifiers: k.modifiers };
    await send(tabId, "Input.dispatchKeyEvent", k.text ? { type: "keyDown", ...base, text: k.text, unmodifiedText: k.text } : { type: "rawKeyDown", ...base });
    await send(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }
}
