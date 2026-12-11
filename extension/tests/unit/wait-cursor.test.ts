// Phase 4, step 4.12. The pure half of wait_for: snapshots, conditions, noise, cursors.
import { beforeEach, describe, expect, it } from "vitest";
import type { PageNode } from "../../src/cdp/a11y";
import type { PageMap } from "../../src/cdp/pagemap";
import type { PageFacts } from "../../src/security/hidden";
import { freshChrome } from "../helpers/setup";

let wc: typeof import("../../src/policy/wait-cursor");

beforeEach(async () => {
  freshChrome();
  wc = await import("../../src/policy/wait-cursor");
});

const node = (id: number, role: string, name: string, extra: Partial<PageNode> = {}): PageNode => ({ depth: 2, role, name, backendDOMNodeId: id, states: [], ...extra });

/** A page with a Moves region (landmark 10) and a Clock region (landmark 20). */
function read(moves: string[], clock = "White 5:00", extraNodes: PageNode[] = []) {
  const runs = [
    ...moves.map((m, i) => ({ text: m, backendNodeId: 100 + i * 2 + 1, hidden: null })),
    { text: clock, backendNodeId: 301, hidden: null },
  ];
  const parentOf = new Map<number, number>();
  moves.forEach((_, i) => {
    parentOf.set(100 + i * 2 + 1, 100 + i * 2);
    parentOf.set(100 + i * 2, 11);
  });
  parentOf.set(11, 10);
  parentOf.set(301, 300);
  parentOf.set(300, 20);
  const map: PageMap = {
    title: "Chess",
    hash: moves.join(",") + clock,
    regions: [
      { id: "r1", role: "region", name: "Moves", counts: {}, nodes: [node(12, "button", "Resign"), ...extraNodes], backendDOMNodeId: 10 },
      { id: "r2", role: "region", name: "Clock", counts: {}, nodes: [node(21, "button", "Pause")], backendDOMNodeId: 20 },
    ],
  };
  const facts = { visibleRuns: runs, visible: runs.map((r) => r.text).join("\n"), parentOf } as unknown as PageFacts;
  return { map, facts };
}

describe("scopes", () => {
  it("scopeFor resolves a region id to its landmark", () => {
    expect(wc.scopeFor(read([]).map, "r1")).toEqual({ landmark: 10 });
    expect(() => wc.scopeFor(read([]).map, "r9")).toThrow(/No region "r9"/);
  });

  it("a region snapshot holds its nodes and its text only", () => {
    const snap = wc.snapOf(read(["1. e4"]), { landmark: 10 });
    expect(snap.text).toBe("1. e4");
    expect([...snap.entries.keys()].sort()).toEqual(["n:12", "t:100"]);
  });

  it("the whole page holds everything", () => {
    expect(wc.snapOf(read(["1. e4"])).text).toBe("1. e4\nWhite 5:00");
  });
});

describe("conditionMet", () => {
  const none = { skip: new Set<string>(), promote: new Set<string>() };

  it("region_changes: a new move line", () => {
    const a = wc.snapOf(read([]), { landmark: 10 });
    const b = wc.snapOf(read(["1. e4"]), { landmark: 10 });
    expect(wc.conditionMet("region_changes", a, b, none)).toBe(true);
    expect(wc.conditionMet("region_changes", a, a, none)).toBe(false);
  });

  it("region_changes: a digits-only change is not a change unless promoted", () => {
    const a = wc.snapOf(read([], "White 5:00"));
    const b = wc.snapOf(read([], "White 4:59"));
    expect(wc.conditionMet("region_changes", a, b, none)).toBe(false);
    expect(wc.conditionMet("region_changes", a, b, { ...none, promote: new Set(["t:300"]) })).toBe(true);
  });

  it("text_appears and text_gone match visible text, case-insensitive", () => {
    const a = wc.snapOf(read([]));
    const b = wc.snapOf(read(["1. e4 e5"]));
    expect(wc.conditionMet("text_appears", a, b, { ...none, text: "E5" })).toBe(true);
    expect(wc.conditionMet("text_appears", a, a, { ...none, text: "e5" })).toBe(false);
    expect(wc.conditionMet("text_gone", b, a, { ...none, text: "e5" })).toBe(true);
  });

  it("ref_changes: only that node counts", () => {
    const a = wc.snapOf(read([]));
    const b = wc.snapOf(read([], "White 5:00", [node(13, "button", "Draw offered")]));
    expect(wc.conditionMet("ref_changes", a, b, { ...none, refKey: "n:12" })).toBe(false);
    const c = wc.snapOf({ ...read([]), map: { ...read([]).map, regions: [{ ...read([]).map.regions[0], nodes: [node(12, "button", "Resign", { states: ["disabled"] })] }, read([]).map.regions[1]] } });
    expect(wc.conditionMet("ref_changes", a, c, { ...none, refKey: "n:12" })).toBe(true);
  });

  it("ignored keys are skipped", () => {
    const a = wc.snapOf(read([]));
    const b = wc.snapOf(read([], "White 5:00", [node(13, "button", "x")]));
    expect(wc.conditionMet("region_changes", a, b, { ...none, skip: new Set(["n:13"]) })).toBe(false);
  });
});

describe("NoiseTracker", () => {
  it("a key that changes only in digits twice is noisy and reported", () => {
    const t = new wc.NoiseTracker(500);
    t.observe(wc.snapOf(read([], "White 5:00")), wc.snapOf(read([], "White 4:59")), 1000);
    expect(t.noisy().size).toBe(0);
    t.observe(wc.snapOf(read([], "White 4:59")), wc.snapOf(read([], "White 4:58")), 2000);
    expect([...t.noisy()]).toEqual(["t:300"]);
    expect(t.report(5, wc.snapOf(read([], "White 4:58")))).toEqual(['ignored text "White 4:58": changes every ~1 s']);
  });

  it("a single digit change is promoted once it has been quiet for the confirm time", () => {
    const t = new wc.NoiseTracker(500);
    t.observe(wc.snapOf(read([], "Score 1")), wc.snapOf(read([], "Score 2")), 1000);
    expect([...t.promoted(["t:300"], 1200)]).toEqual([]);
    expect([...t.promoted(["t:300"], 1600)]).toEqual(["t:300"]);
  });
});

describe("cursor store", () => {
  it("mints c_<n> cursors, keeps the last 5 per tab", () => {
    const ids = Array.from({ length: 6 }, () => wc.saveCursor(1, read([]) as never));
    for (const id of ids) expect(id).toMatch(/^c_\d+$/);
    expect(wc.getCursor(1, ids[0])).toBeUndefined();
    expect(wc.getCursor(1, ids[5])).toBeDefined();
    expect(wc.getCursor(2, ids[5])).toBeUndefined();
  });

  it("is cleared on a main-frame navigation and on tab close", () => {
    const id = wc.saveCursor(1, read([]) as never);
    wc.rememberAfter(1, read([]) as never);
    (chrome.tabs.onUpdated as unknown as { emit: (...a: unknown[]) => void }).emit(1, { url: "https://x.example/" }, {});
    expect(wc.getCursor(1, id)).toBeUndefined();
    expect(wc.lastAfterFor(1)).toBeUndefined();
  });
});
