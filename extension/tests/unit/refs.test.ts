// Phase 3, step 3.6. Refs die on navigation; a stale ref never resolves to a new node.
import { beforeEach, describe, expect, it } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { freshChrome } from "../helpers/setup";

let fake: FakeChrome;
let refs: typeof import("../../src/cdp/refs");
beforeEach(async () => {
  fake = freshChrome();
  refs = await import("../../src/cdp/refs");
});

describe("refs", () => {
  it("mints consecutive refs and reuses the ref for the same node", () => {
    const a = refs.refFor(1, 50);
    const b = refs.refFor(1, 60);
    expect(Number(b.slice(4))).toBe(Number(a.slice(4)) + 1);
    expect(refs.refFor(1, 50)).toBe(a);
    expect(refs.resolveRef(1, b)).toBe(60);
  });

  it("BB-069: a worker restart does not hand out the old ref numbers again", async () => {
    const before = refs.refFor(1, 50);
    freshChrome(); // a new worker: modules load again
    const again = await import("../../src/cdp/refs");
    expect(again.refFor(1, 70)).not.toBe(before);
    expect(() => again.resolveRef(1, before)).toThrow(/read_page or find again/);
  });

  it("refs are per tab", () => {
    const ref = refs.refFor(1, 50);
    expect(() => refs.resolveRef(2, ref)).toThrow(refs.RefNotFoundError);
  });

  it("unknown or malformed refs throw ref_not_found with a hint", () => {
    expect(() => refs.resolveRef(1, "ref_9")).toThrow(/read_page/);
    expect(() => refs.resolveRef(1, "garbage")).toThrow(refs.RefNotFoundError);
  });

  it("after clearRefs, an old ref fails and new refs never reuse its number", () => {
    const old = refs.refFor(1, 50);
    refs.clearRefs(1);
    expect(() => refs.resolveRef(1, old)).toThrow(refs.RefNotFoundError);
    expect(Number(refs.refFor(1, 70).slice(4))).toBe(Number(old.slice(4)) + 1);
  });

  it("a main-frame navigation clears the tab's refs; a subframe one does not", () => {
    const ref = refs.refFor(1, 50);
    fake.chrome.debugger.onEvent.emit({ tabId: 1 }, "Page.frameNavigated", { frame: { id: "s", parentId: "m" } });
    expect(refs.resolveRef(1, ref)).toBe(50);
    fake.chrome.debugger.onEvent.emit({ tabId: 1 }, "Page.frameNavigated", { frame: { id: "m" } });
    expect(() => refs.resolveRef(1, ref)).toThrow(refs.RefNotFoundError);
  });

  it("a URL change or tab close clears refs", () => {
    const a = refs.refFor(1, 50);
    fake.chrome.tabs.onUpdated.emit(1, { url: "https://b.example/" }, {});
    expect(() => refs.resolveRef(1, a)).toThrow();
    const b = refs.refFor(3, 50);
    fake.chrome.tabs.onRemoved.emit(3, {});
    expect(() => refs.resolveRef(3, b)).toThrow();
  });
});
