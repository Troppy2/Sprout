// Phase 4, step 4.6. The submit classifier is pure: a table of cases.
import { describe, expect, it } from "vitest";
import type { TargetInfo } from "../../src/cdp/target";
import { isSubmitKey, isSubmitLike } from "../../src/policy/submit";

const t = (over: Partial<TargetInfo>): TargetInfo => ({
  point: { x: 1, y: 1 },
  backendDOMNodeId: 1,
  tag: "button",
  label: "",
  inForm: false,
  ...over,
});

describe("isSubmitLike", () => {
  const cases: Array<[string, Partial<TargetInfo>, boolean]> = [
    ["button with no type in a form", { tag: "button", inForm: true, label: "Go" }, true],
    ["button type=submit in a form", { tag: "button", inputType: "submit", inForm: true, label: "Go" }, true],
    ["button type=button in a form, neutral label", { tag: "button", inputType: "button", inForm: true, label: "Add one" }, false],
    ["button outside a form, neutral label", { tag: "button", label: "Add one" }, false],
    ["input type=submit", { tag: "input", inputType: "submit", label: "Go" }, true],
    ["input type=image", { tag: "input", inputType: "image", label: "" }, true],
    ["Subscribe button outside a form", { tag: "button", inputType: "button", label: "Subscribe" }, true],
    ["link styled as a button: Place order", { tag: "a", label: "Place order" }, true],
    ["div button: Delete account", { tag: "div", label: "Delete account" }, true],
    ["case-insensitive: BUY NOW", { tag: "a", label: "BUY NOW" }, true],
    ["whole word only: Postcode is not post", { tag: "a", label: "Postcode lookup" }, false],
    ["whole word only: Sender details is not send", { tag: "a", label: "Sender details" }, false],
    ["a text field labelled Post title is a field, not a submit", { tag: "input", inputType: "text", label: "Post title", inForm: true }, false],
    ["a textarea labelled Message to send", { tag: "textarea", label: "Message to send", inForm: true }, false],
    ["a select labelled Payment method", { tag: "select", label: "Pay with", inForm: true }, false],
    ["checkbox in a form", { tag: "input", inputType: "checkbox", label: "I accept the terms", inForm: true }, false],
  ];
  for (const [name, over, want] of cases) {
    it(name, () => expect(isSubmitLike(t(over))).toBe(want));
  }
});

describe("isSubmitKey", () => {
  const field = t({ tag: "input", inputType: "email", inForm: true, label: "Email" });
  it("Enter in a field inside a form submits", () => expect(isSubmitKey("Enter", field)).toBe(true));
  it("Enter in a field outside a form does not", () => expect(isSubmitKey("Enter", { ...field, inForm: false })).toBe(false));
  it("Tab is not a submit", () => expect(isSubmitKey("Tab", field)).toBe(false));
  it("Enter in a textarea is a newline", () => expect(isSubmitKey("Enter", t({ tag: "textarea", inForm: true }))).toBe(false));
  it("ctrl+Enter in a textarea submits", () => expect(isSubmitKey("ctrl+Enter", t({ tag: "textarea", inForm: true }))).toBe(true));
  it("Enter or Space on a submit button submits", () => {
    const b = t({ tag: "button", inForm: true, label: "Subscribe" });
    expect(isSubmitKey("Enter", b)).toBe(true);
    expect(isSubmitKey("Space", b)).toBe(true);
  });
  it("Enter on a neutral button does not", () => expect(isSubmitKey("Enter", t({ tag: "button", inputType: "button", label: "Add one" }))).toBe(false));
  it("a sequence containing Enter submits", () => expect(isSubmitKey("Tab Enter", field)).toBe(true));
});

describe("isSubmitKey: focus can move inside a sequence (SEC-072)", () => {
  const field = t({ tag: "input", inputType: "search", inForm: false, label: "Search" });
  it("Enter after Tab asks, even when the start element would not submit", () => {
    expect(isSubmitKey("Tab Tab Enter", field)).toBe(true);
    expect(isSubmitKey("shift+Tab Enter", field)).toBe(true);
  });
  it("Space after an arrow key asks (radio groups, menus move focus)", () => {
    expect(isSubmitKey("ArrowDown Space", t({ tag: "input", inputType: "radio", label: "Plan" }))).toBe(true);
  });
  it("Home, End, PageUp, PageDown also make the target unknown", () => {
    for (const k of ["Home", "End", "PageUp", "PageDown"]) expect(isSubmitKey(`${k} Enter`, field)).toBe(true);
  });
  it("focus movers with no Enter or Space after them do not ask", () => {
    expect(isSubmitKey("Tab Tab", field)).toBe(false);
    expect(isSubmitKey("Enter Tab", field)).toBe(false);
  });
  it("a key string that cannot be parsed asks instead of allowing", () => {
    expect(isSubmitKey("ctrl+NotAKey", field)).toBe(true);
  });
  it("with no focused element, Enter or Space asks; other keys do not", () => {
    expect(isSubmitKey("Enter", null)).toBe(true);
    expect(isSubmitKey("Space", null)).toBe(true);
    expect(isSubmitKey("Escape", null)).toBe(false);
  });
});
