// Phase 3, step 3.13.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { freshChrome } from "../helpers/setup";

let t: typeof import("../../src/policy/taint");
beforeEach(async () => {
  freshChrome();
  t = await import("../../src/policy/taint");
});

describe("origin pinning", () => {
  it("nothing read: no pin", async () => {
    expect(await t.pinnedFrom("a#1", "https://b.com")).toBeNull();
  });
  it("after markRead(a.com), navigating to b.com returns a.com", async () => {
    await t.markRead("a#1", "https://a.com");
    expect(await t.pinnedFrom("a#1", "https://b.com")).toBe("https://a.com");
  });
  it("navigating within a.com returns null", async () => {
    await t.markRead("a#1", "https://a.com");
    expect(await t.pinnedFrom("a#1", "https://a.com")).toBeNull();
  });
  it("about:blank is never a move", async () => {
    await t.markRead("a#1", "https://a.com");
    expect(await t.pinnedFrom("a#1", "about:blank")).toBeNull();
  });
  it("acceptMove(b.com) makes b.com the pinned origin", async () => {
    await t.markRead("a#1", "https://a.com");
    await t.acceptMove("a#1", "https://b.com");
    expect(await t.pinnedFrom("a#1", "https://b.com")).toBeNull();
    expect(await t.pinnedFrom("a#1", "https://a.com")).toBe("https://b.com");
  });
  it("taint is per agent: agent 2 is not pinned by agent 1's read", async () => {
    await t.markRead("a#1", "https://a.com");
    expect(await t.pinnedFrom("b#2", "https://b.com")).toBeNull();
  });
  it("taint survives a worker restart (reads chrome.storage.session)", async () => {
    await t.markRead("a#1", "https://a.com");
    vi.resetModules();
    const again = await import("../../src/policy/taint");
    expect(await again.pinnedFrom("a#1", "https://b.com")).toBe("https://a.com");
  });
  it("a storage error is treated as pinned to an unknown origin (fail closed)", async () => {
    vi.spyOn(chrome.storage.session, "get").mockRejectedValueOnce(new Error("x"));
    expect(await t.pinnedFrom("a#1", "https://b.com")).toBe("unknown");
  });
});

describe("review fixes (BB-057)", () => {
  it("two agents reading at the same time both stay pinned", async () => {
    await Promise.all([t.markRead("a#1", "https://a.com"), t.markRead("b#1", "https://b.com")]);
    expect(await t.pinnedFrom("a#1", "https://x.com")).toBe("https://a.com");
    expect(await t.pinnedFrom("b#1", "https://x.com")).toBe("https://b.com");
  });

  it("reading a second origin does not erase the first: moving to it still asks", async () => {
    await t.markRead("a#1", "https://secret.com");
    await t.markRead("a#1", "https://evil.com");
    expect(await t.pinnedFrom("a#1", "https://evil.com")).toBe("https://secret.com");
  });

  it("acceptMove resets the read set to the target", async () => {
    await t.markRead("a#1", "https://a.com");
    await t.markRead("a#1", "https://b.com");
    await t.acceptMove("a#1", "https://c.com");
    expect(await t.pinnedFrom("a#1", "https://c.com")).toBeNull();
    expect(await t.pinnedFrom("a#1", "https://a.com")).toBe("https://c.com");
  });
});
