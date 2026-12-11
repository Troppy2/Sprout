// Phase 4, steps 4.3 and 4.4. cdp/input.ts sends trusted CDP input events, in order, awaited.
import { beforeEach, describe, expect, it } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { freshChrome } from "../helpers/setup";

let fake: FakeChrome;
let input: typeof import("../../src/cdp/input");
let tabId: number;

beforeEach(async () => {
  fake = freshChrome();
  tabId = await fake.addSproutTab("http://127.0.0.1:8787/form.html");
  input = await import("../../src/cdp/input");
  for (const m of ["Input.dispatchMouseEvent", "Input.dispatchKeyEvent", "Input.insertText"]) fake.cdp.set(m, () => ({}));
});

const calls = (method: string) =>
  fake.chrome.debugger.sendCommand.mock.calls.filter(([, m]) => m === method).map(([, , p]) => p as Record<string, unknown>);

describe("click", () => {
  it("moves, presses and releases at the point", async () => {
    await input.click(tabId, { x: 12, y: 34 }, "left", 1);
    expect(calls("Input.dispatchMouseEvent").map((p) => p.type)).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
    expect(calls("Input.dispatchMouseEvent")[1]).toMatchObject({ x: 12, y: 34, button: "left", clickCount: 1 });
  });
  it("a double click is two press/release pairs, the second with clickCount 2", async () => {
    await input.click(tabId, { x: 1, y: 1 }, "left", 2);
    const evs = calls("Input.dispatchMouseEvent");
    expect(evs.map((p) => `${p.type}:${p.clickCount ?? ""}`)).toEqual(["mouseMoved:", "mousePressed:1", "mouseReleased:1", "mousePressed:2", "mouseReleased:2"]);
  });
  it("waits for each event before the next (no fire-and-forget)", async () => {
    const order: string[] = [];
    fake.cdp.set("Input.dispatchMouseEvent", (_t, p) => new Promise((r) => setTimeout(() => (order.push(p.type), r({})), p.type === "mousePressed" ? 20 : 0)));
    await input.click(tabId, { x: 1, y: 1 }, "left", 1);
    expect(order).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
  });
});

describe("wheel", () => {
  it("one mouseWheel event at the point; positive deltaY scrolls down", async () => {
    await input.wheel(tabId, { x: 5, y: 6 }, 0, 300);
    expect(calls("Input.dispatchMouseEvent")).toEqual([{ type: "mouseWheel", x: 5, y: 6, deltaX: 0, deltaY: 300 }]);
  });
});

describe("keyboard", () => {
  it("insertText sends the text once and nothing else", async () => {
    await input.insertText(tabId, "Sam Lee");
    expect(calls("Input.insertText")).toEqual([{ text: "Sam Lee" }]);
    expect(calls("Input.dispatchMouseEvent")).toEqual([]);
  });
  it("pressKey sends keyDown then keyUp with codes and modifier bits", async () => {
    await input.pressKey(tabId, "shift+Tab");
    const evs = calls("Input.dispatchKeyEvent");
    expect(evs.map((p) => p.type)).toEqual(["rawKeyDown", "keyUp"]);
    expect(evs[0]).toMatchObject({ key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
  });
  it("a printable key is a keyDown with text", async () => {
    await input.pressKey(tabId, "a");
    expect(calls("Input.dispatchKeyEvent")[0]).toMatchObject({ type: "keyDown", key: "a", text: "a" });
  });
  it("a sequence presses each key in turn", async () => {
    await input.pressKey(tabId, "ctrl+a Delete");
    expect(calls("Input.dispatchKeyEvent").map((p) => `${p.type}:${p.key}`)).toEqual(["rawKeyDown:a", "keyUp:a", "rawKeyDown:Delete", "keyUp:Delete"]);
  });
  it("unknown keys throw before anything is sent", async () => {
    await expect(input.pressKey(tabId, "Tab Hyper")).rejects.toThrow(/Unknown key/);
    expect(calls("Input.dispatchKeyEvent")).toEqual([]);
  });
});
