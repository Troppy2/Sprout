// Phase 4, step 4.4. Key combo parsing is pure.
import { describe, expect, it } from "vitest";
import { parseCombo, parseKeys } from "../../src/cdp/keys";

describe("parseCombo", () => {
  it("named keys carry their virtual key codes", () => {
    expect(parseCombo("Enter")).toMatchObject({ key: "Enter", code: "Enter", keyCode: 13, modifiers: 0 });
    expect(parseCombo("Tab")).toMatchObject({ keyCode: 9 });
    expect(parseCombo("Escape")).toMatchObject({ keyCode: 27 });
    expect(parseCombo("esc")).toMatchObject({ key: "Escape" });
    expect(parseCombo("Backspace")).toMatchObject({ keyCode: 8 });
    expect(parseCombo("ArrowLeft")).toMatchObject({ keyCode: 37 });
    expect(parseCombo("ArrowUp")).toMatchObject({ keyCode: 38 });
    expect(parseCombo("ArrowRight")).toMatchObject({ keyCode: 39 });
    expect(parseCombo("ArrowDown")).toMatchObject({ keyCode: 40 });
  });
  it("modifier bits: Alt=1, Ctrl=2, Meta=4, Shift=8", () => {
    expect(parseCombo("alt+a").modifiers).toBe(1);
    expect(parseCombo("ctrl+a").modifiers).toBe(2);
    expect(parseCombo("cmd+a").modifiers).toBe(4);
    expect(parseCombo("shift+Tab").modifiers).toBe(8);
    expect(parseCombo("ctrl+shift+k").modifiers).toBe(10);
  });
  it("a printable letter types text unless ctrl/alt/meta is held", () => {
    expect(parseCombo("a")).toMatchObject({ key: "a", code: "KeyA", keyCode: 65, text: "a" });
    expect(parseCombo("ctrl+a").text).toBeUndefined();
    expect(parseCombo("shift+a")).toMatchObject({ key: "A", text: "A" });
  });
  it("digits and Space", () => {
    expect(parseCombo("7")).toMatchObject({ code: "Digit7", keyCode: 55, text: "7" });
    expect(parseCombo("Space")).toMatchObject({ key: " ", code: "Space", keyCode: 32, text: " " });
  });
  it("unknown keys throw", () => {
    expect(() => parseCombo("Hyper")).toThrow(/Unknown key/);
    expect(() => parseCombo("ctrl+")).toThrow();
    expect(() => parseCombo("")).toThrow();
  });
});

describe("parseKeys", () => {
  it("splits a space separated sequence", () => {
    expect(parseKeys("ctrl+a Delete").map((k) => k.key)).toEqual(["a", "Delete"]);
  });
  it("caps the sequence length", () => {
    expect(() => parseKeys(Array(21).fill("Tab").join(" "))).toThrow(/at most/);
  });
});
