// Phase 4, step 4.8. diffMaps is pure.
import { beforeEach, describe, expect, it } from "vitest";
import { freshChrome } from "../helpers/setup";
import type { PageNode } from "../../src/cdp/a11y";
import type { PageMap, Region } from "../../src/cdp/pagemap";

let diff: typeof import("../../src/cdp/diff");

beforeEach(async () => {
  freshChrome();
  diff = await import("../../src/cdp/diff");
});

const node = (id: number, role: string, name: string, extra: Partial<PageNode> = {}): PageNode => ({ depth: 2, role, name, backendDOMNodeId: id, states: [], ...extra });
const region = (id: string, role: string, nodes: PageNode[], name = ""): Region => ({ id, role, name, counts: {}, nodes });
const map = (regions: Region[]): PageMap => ({ title: "t", hash: "h", regions });

describe("diffMaps", () => {
  const base = () => map([region("r1", "main", [node(10, "button", "Add one"), node(11, "textbox", "Name", { value: "" })])]);

  it("same map -> no changes", () => {
    expect(diff.diffMaps(base(), base())).toEqual({ navigated: false, changes: [] });
  });

  it("a renamed button -> changed with before/after", () => {
    const after = base();
    after.regions[0].nodes[0] = node(10, "button", "Undo");
    const d = diff.diffMaps(base(), after);
    expect(d.changes).toEqual([expect.objectContaining({ kind: "changed", regionId: "r1", role: "button", before: '"Add one"', after: '"Undo"' })]);
  });

  it("a typed value and a new state show as changed", () => {
    const after = base();
    after.regions[0].nodes[1] = node(11, "textbox", "Name", { value: "Sam", states: ["focused"] });
    const [c] = diff.diffMaps(base(), after).changes;
    expect(c.before).toBe('"Name" value=""');
    expect(c.after).toBe('"Name" [focused] value="Sam"');
  });

  it("a sensitive value never shows, only [hidden]", () => {
    const before = map([region("r1", "form", [node(12, "textbox", "Password", { sensitive: "password" })])]);
    const after = map([region("r1", "form", [node(12, "textbox", "Password", { sensitive: "password", states: ["focused"] })])]);
    const [c] = diff.diffMaps(before, after).changes;
    expect(c.after).toContain("[hidden]");
  });

  it("a new button -> added; a removed one -> removed", () => {
    const after = base();
    after.regions[0].nodes = [after.regions[0].nodes[1], node(31, "button", "Undo")];
    const kinds = diff.diffMaps(base(), after).changes.map((c) => `${c.kind}:${c.role}`);
    expect(kinds).toEqual(["removed:button", "added:button"]);
  });

  it("a different region list -> navigated", () => {
    const after = map([region("r1", "navigation", [node(40, "link", "Home")])]);
    expect(diff.diffMaps(base(), after).navigated).toBe(true);
  });

  it("renderDiff: one changed line names the ref and region", () => {
    const after = base();
    after.regions[0].nodes[0] = node(10, "button", "Undo");
    const text = diff.renderDiff(7, diff.diffMaps(base(), after));
    expect(text).toMatch(/^Changed in r1 main:/m);
    expect(text).toMatch(/ref_\d+ button "Add one" -> "Undo"/);
  });

  it("renderDiff: nothing changed says so", () => {
    expect(diff.renderDiff(7, diff.diffMaps(base(), base()))).toBe("No visible change.");
  });

  it("renderDiff over MAX_DIFF_LINES says to call read_page", () => {
    const after = base();
    after.regions[0].nodes.push(...Array.from({ length: diff.MAX_DIFF_LINES + 1 }, (_, i) => node(100 + i, "link", `L${i}`)));
    expect(diff.renderDiff(7, diff.diffMaps(base(), after))).toMatch(/^Large change \(\d+ updates\): call read_page/);
  });

  it("renderDiff navigated says to call read_page", () => {
    const after = map([region("r1", "navigation", [node(40, "link", "Home")])]);
    expect(diff.renderDiff(7, diff.diffMaps(base(), after))).toBe("The page changed: call read_page for the new map.");
  });
});

describe("diffText", () => {
  it("a counter text change shows as one text line", () => {
    const before = [{ text: "Counter:", backendNodeId: 50, hidden: null }, { text: "0", backendNodeId: 51, hidden: null }];
    const after = [{ text: "Counter:", backendNodeId: 50, hidden: null }, { text: "1", backendNodeId: 52, hidden: null }];
    const parentOf = new Map([[50, 5], [51, 6], [52, 6]]);
    expect(diff.diffText(before, after, parentOf, parentOf)).toEqual([{ regionId: "", kind: "changed", ref: "", role: "text", before: '"0"', after: '"1"' }]);
  });
  it("new text under a new parent is added", () => {
    const parentOf = new Map([[60, 9]]);
    const changes = diff.diffText([], [{ text: "Saved!", backendNodeId: 60, hidden: null }], new Map(), parentOf);
    expect(changes).toEqual([expect.objectContaining({ kind: "added", role: "text", after: '"Saved!"' })]);
  });
});
