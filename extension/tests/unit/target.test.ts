// Phase 4, step 4.2. Never click blindly: the hit test must land on the target.
import { beforeEach, describe, expect, it } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { installDom, type FakeDom } from "../helpers/fake-dom";
import type { El } from "../helpers/fake-page";
import { freshChrome } from "../helpers/setup";

let fake: FakeChrome;
let dom: FakeDom;
let tabId: number;
let target: typeof import("../../src/cdp/target");
let refs: typeof import("../../src/cdp/refs");

const page: El[] = [
  {
    tag: "main",
    role: "main",
    kids: [
      { tag: "button", role: "button", text: "Add one", attrs: { id: "inc", type: "button" } },
      { tag: "button", role: "button", text: "Covered button", attrs: { id: "covered", type: "button" }, box: [10, 500, 200, 40] },
      { tag: "div", text: "Cookie banner", attrs: { id: "cover" }, box: [10, 500, 200, 40] },
      {
        tag: "form",
        role: "form",
        name: "Signup",
        attrs: { action: "/submitted" },
        kids: [
          { tag: "input", role: "textbox", name: "Email", attrs: { id: "email", type: "email", name: "email", autocomplete: "email" } },
          { tag: "button", role: "button", attrs: { id: "sub" }, kids: [{ tag: "span", text: "Subscribe", attrs: { id: "sub-label" } }] },
        ],
      },
    ],
  },
];

beforeEach(async () => {
  fake = freshChrome();
  tabId = await fake.addSproutTab("http://127.0.0.1:8787/form.html");
  dom = installDom(fake, page);
  target = await import("../../src/cdp/target");
  refs = await import("../../src/cdp/refs");
});

const ref = (domId: string) => refs.refFor(tabId, dom.byId(domId));

describe("targetForRef", () => {
  it("returns the center of the box and the element facts", async () => {
    const t = await target.targetForRef(tabId, ref("sub"));
    expect(t).toMatchObject({ tag: "button", label: "Subscribe", inForm: true, formAction: "http://127.0.0.1:8787/submitted" });
    expect(t.backendDOMNodeId).toBe(dom.byId("sub"));
  });

  it("a covered button reports what covers it", async () => {
    await expect(target.targetForRef(tabId, ref("covered"))).rejects.toThrow(/covered by div/);
  });

  it("a hit on a child of the target is fine", async () => {
    const t = await target.targetForRef(tabId, ref("sub"));
    expect(t.point.x).toBeGreaterThan(0);
  });

  it("an unknown ref fails loudly", async () => {
    await expect(target.targetForRef(tabId, "ref_1")).rejects.toThrow(/not a current ref/);
  });

  it("fills inputType and autocomplete for the sensitive and submit checks", async () => {
    const t = await target.targetForRef(tabId, ref("email"));
    expect(t).toMatchObject({ tag: "input", inputType: "email", autocomplete: "email", editable: true, inForm: true });
  });
});

describe("targetForPoint", () => {
  it("a point on a span inside a button resolves to the button", async () => {
    const span = dom.nodes.get(dom.byId("sub-label"))!;
    const t = await target.targetForPoint(tabId, { x: span.box![0] + 5, y: span.box![1] + 5 });
    expect(t.backendDOMNodeId).toBe(dom.byId("sub"));
    expect(t.label).toBe("Subscribe");
  });

  it("a point on the cover is the cover, not the button under it", async () => {
    const t = await target.targetForPoint(tabId, { x: 50, y: 510 });
    expect(t.backendDOMNodeId).toBe(dom.byId("cover"));
  });
});

// BB-076 (2026-12-10, Nemotron session): DOM.getNodeForLocation takes DOCUMENT
// pixels, but box models and input events are in viewport pixels. Every hit test
// on a scrolled page checked the wrong spot: "No node found", or a false
// "covered by div", or (worse) the covered check passing on the wrong element.
describe("hit test on a scrolled page (BB-076)", () => {
  const longPage: El[] = [
    {
      tag: "main",
      role: "main",
      kids: [
        { tag: "button", role: "button", text: "Near top", attrs: { id: "top", type: "button" }, box: [10, 100, 200, 40] },
        { tag: "button", role: "button", text: "Far down", attrs: { id: "far", type: "button" }, box: [10, 1200, 200, 40] },
        { tag: "button", role: "button", text: "Buy now", attrs: { id: "buried", type: "button" }, box: [10, 1500, 200, 40] },
        { tag: "div", text: "Overlay", attrs: { id: "overlay" }, box: [10, 1500, 200, 40] },
      ],
    },
  ];

  beforeEach(() => dom.serve(longPage));

  it("a ref below the fold hits itself once scrolled into view", async () => {
    fake.layout.scrollY = 1000;
    const t = await target.targetForRef(tabId, ref("far"));
    expect(t.backendDOMNodeId).toBe(dom.byId("far"));
    expect(t.point.y).toBe(220); // viewport pixels, for the click
  });

  it("a small scroll does not turn into a false 'covered'", async () => {
    fake.layout.scrollY = 50;
    const t = await target.targetForRef(tabId, ref("top"));
    expect(t.backendDOMNodeId).toBe(dom.byId("top"));
  });

  it("the covered check still sees a cover on a scrolled page", async () => {
    fake.layout.scrollY = 1000;
    await expect(target.targetForRef(tabId, ref("buried"))).rejects.toThrow(/covered by div/);
  });

  it("a coordinate on a scrolled page names the element really under it", async () => {
    fake.layout.scrollY = 1000;
    const t = await target.targetForPoint(tabId, { x: 110, y: 220 });
    expect(t.backendDOMNodeId).toBe(dom.byId("far"));
    expect(t.point).toEqual({ x: 110, y: 220 });
  });
});
