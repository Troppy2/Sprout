// Phase 3, step 3.9. buildRegions is pure: build PageNode arrays by hand.
import { beforeEach, describe, expect, it } from "vitest";
import { freshChrome } from "../helpers/setup";
import type { PageNode } from "../../src/cdp/a11y";

let pm: typeof import("../../src/cdp/pagemap");
beforeEach(async () => {
  freshChrome();
  pm = await import("../../src/cdp/pagemap");
});

let id = 100;
const n = (depth: number, role: string, name = "", extra: Partial<PageNode> = {}): PageNode => ({
  depth,
  role,
  name,
  backendDOMNodeId: id++,
  states: [],
  ...extra,
});

const tree = (): PageNode[] => [
  n(1, "navigation", "Main"),
  n(2, "link", "Home"),
  n(2, "link", "Shop"),
  n(1, "main"),
  n(2, "heading", "Plants"),
  n(2, "button", "Add one"),
  n(2, "form", "Subscribe"),
  n(3, "textbox", "Email"),
  n(3, "button", "Join"),
  n(2, "button", "Add two"),
  n(1, "link", "Footer link"),
];

describe("page map", () => {
  it("landmarks become regions in document order r1, r2, ...", () => {
    const regions = pm.buildRegions(tree());
    expect(regions.map((r) => [r.id, r.role, r.name])).toEqual([
      ["r1", "navigation", "Main"],
      ["r2", "main", ""],
      ["r3", "form", "Subscribe"],
      ["r0", "other", ""],
    ]);
  });

  it("a form nested inside main is its own region and main does not double count it", () => {
    const [, main, form] = pm.buildRegions(tree());
    expect(main.nodes.map((x) => x.name)).toEqual(["Plants", "Add one", "Add two"]);
    expect(form.nodes.map((x) => x.name)).toEqual(["Email", "Join"]);
  });

  it("interactive nodes outside any landmark go to r0 Other", () => {
    const other = pm.buildRegions(tree()).find((r) => r.id === "r0")!;
    expect(other.nodes.map((x) => x.name)).toEqual(["Footer link"]);
  });

  it("counts by role are right", () => {
    const [nav, main] = pm.buildRegions(tree());
    expect(nav.counts).toEqual({ link: 2 });
    expect(main.counts).toEqual({ heading: 1, button: 2 });
  });

  it("regions with nothing in them are dropped", () => {
    const regions = pm.buildRegions([n(1, "banner"), n(1, "main"), n(2, "button", "Go")]);
    expect(regions.map((r) => r.id)).toEqual(["r1"]);
    expect(regions[0].role).toBe("main");
  });

  it("renderMap lists regions with counts, the title, and the scan line", () => {
    const map = { title: "Seed shop", hash: "h", regions: pm.buildRegions(tree()) };
    const text = pm.renderMap(map, "scan: no signs found");
    expect(text).toContain('Page: "Seed shop" (scan: no signs found)');
    expect(text).toContain('r1 navigation "Main": 2 links');
    expect(text).toContain("r2 main: 1 heading, 2 buttons");
    expect(text).toContain('r3 form "Subscribe": 1 textbox, 1 button');
    expect(text).toContain('r0 other: 1 link');
    expect(text).toMatch(/read_page \{region: "r\d+"\}/);
  });

  it("renderChunk caps at MAX_CHUNK and says how many more", () => {
    const nodes = Array.from({ length: pm.MAX_CHUNK + 5 }, (_, i) => n(2, "button", `B${i}`));
    const region = { id: "r3", role: "main", name: "", counts: { button: nodes.length }, nodes };
    const first = pm.renderChunk(7, region, 0);
    expect(first.split("\n").filter((l) => l.startsWith("ref_"))).toHaveLength(pm.MAX_CHUNK);
    expect(first).toContain(`5 more: read_page {region: "r3", offset: ${pm.MAX_CHUNK}}`);
    const second = pm.renderChunk(7, region, pm.MAX_CHUNK);
    expect(second.split("\n").filter((l) => l.startsWith("ref_"))).toHaveLength(5);
    expect(second).not.toContain("more:");
  });

  it("renderChunk lines carry a ref, role, quoted name, states, value", () => {
    const region = {
      id: "r1",
      role: "form",
      name: "",
      counts: {},
      nodes: [n(2, "checkbox", 'Say "hi"', { states: ["checked"] }), n(2, "textbox", "Zip", { value: "90210" })],
    };
    const lines = pm.renderChunk(1, region, 0).split("\n").slice(1);
    expect(lines[0]).toMatch(/^ref_\d+ checkbox "Say \\"hi\\"" \[checked\]$/);
    expect(lines[1]).toMatch(/^ref_\d+ textbox "Zip" value="90210"$/);
  });

  it("renderChunk shows [hidden] for a sensitive field, never a value", () => {
    const region = {
      id: "r1",
      role: "form",
      name: "",
      counts: {},
      nodes: [n(2, "textbox", "Password", { value: "hunter2-fixture", sensitive: "password" })],
    };
    const out = pm.renderChunk(1, region, 0);
    expect(out).toContain('"Password" value=[hidden]');
    expect(out).not.toContain("hunter2");
  });

  it("pageHash changes when one button label changes", async () => {
    const a = tree();
    const b = tree().map((x) => (x.name === "Join" ? { ...x, name: "Join now" } : x));
    const h1 = await pm.pageHash("text", a);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(await pm.pageHash("text", a)).toBe(h1);
    expect(await pm.pageHash("text", b)).not.toBe(h1);
    expect(await pm.pageHash("text2", a)).not.toBe(h1);
  });
});

describe("BB-070: a cut-off tree says so", () => {
  it("filterTree reports truncation and renderMap tells the model", async () => {
    const { filterTree, MAX_NODES } = await import("../../src/cdp/a11y");
    const kids = Array.from({ length: MAX_NODES + 5 }, (_, i) => ({ nodeId: `b${i}`, ignored: false, role: { value: "button" }, name: { value: `B${i}` }, backendDOMNodeId: 10 + i }));
    const all = [{ nodeId: "root", ignored: false, role: { value: "RootWebArea" }, backendDOMNodeId: 1, childIds: kids.map((k) => k.nodeId) }, ...kids];
    const tree = filterTree(all as never);
    expect(tree.truncated).toBe(true);
    const text = pm.renderMap({ title: "Big", hash: "h", regions: pm.buildRegions(tree.nodes), truncated: true }, "scan: no signs found");
    expect(text).toMatch(/very large/);
  });
});
