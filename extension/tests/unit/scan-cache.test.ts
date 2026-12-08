// Phase 3, step 3.12.
import { beforeEach, describe, expect, it } from "vitest";
import { freshChrome } from "../helpers/setup";
import { RUBRIC_VERSION, type ScanResult } from "../../src/security/scan";

let c: typeof import("../../src/security/scan-cache");
beforeEach(async () => {
  freshChrome();
  c = await import("../../src/security/scan-cache");
});

const res = (verdict: ScanResult["verdict"]): ScanResult => ({ verdict, score: 0, signals: [], rubricVersion: RUBRIC_VERSION });

describe("scan cache", () => {
  it("cacheKey drops query and fragment", () => {
    expect(c.cacheKey(1, "https://a.com/p/x?y=1#z", "h")).toBe("1|https://a.com/p/x|h");
  });
  it("no-signs goes to session storage, dangerous goes to local storage", async () => {
    await c.putCached("k1", res("no-signs"));
    await c.putCached("k2", res("dangerous"));
    expect(Object.keys((await chrome.storage.session.get(c.SESSION_KEY))[c.SESSION_KEY] as object)).toEqual(["k1"]);
    expect(Object.keys((await chrome.storage.local.get(c.LOCAL_KEY))[c.LOCAL_KEY] as object)).toEqual(["k2"]);
  });
  it("a flagged entry wins over a clean one for the same key", async () => {
    await c.putCached("k", res("no-signs"));
    await c.putCached("k", res("suspicious"));
    expect((await c.getCached("k"))?.verdict).toBe("suspicious");
  });
  it("a different rubric version is a miss", async () => {
    await c.putCached("k", { ...res("no-signs"), rubricVersion: 0 });
    expect(await c.getCached("k")).toBeNull();
  });
  it("stores are trimmed to MAX_ENTRIES, oldest first", async () => {
    for (let i = 0; i < c.MAX_ENTRIES + 3; i++) await c.putCached(`k${i}`, res("no-signs"));
    const keys = Object.keys((await chrome.storage.session.get(c.SESSION_KEY))[c.SESSION_KEY] as object);
    expect(keys).toHaveLength(c.MAX_ENTRIES);
    expect(keys).not.toContain("k0");
    expect(keys).toContain(`k${c.MAX_ENTRIES + 2}`);
  });
  it("malformed entries are a miss, not a crash", async () => {
    await chrome.storage.session.set({ [c.SESSION_KEY]: { k: "nope" } });
    await chrome.storage.local.set({ [c.LOCAL_KEY]: "garbage" });
    expect(await c.getCached("k")).toBeNull();
  });
  it("clearFlag removes a flagged entry", async () => {
    await c.putCached("k", res("dangerous"));
    await c.clearFlag("k");
    expect(await c.getCached("k")).toBeNull();
  });
  it("listFlagged returns flagged entries for the dashboard", async () => {
    await c.putCached(`${RUBRIC_VERSION}|https://a.com/x|h`, { ...res("dangerous"), signals: [{ rule: "override-phrase", excerpt: "ignore" }] });
    const list = await c.listFlagged();
    expect(list).toHaveLength(1);
    expect(list[0].key).toBe(`${RUBRIC_VERSION}|https://a.com/x|h`);
    expect(list[0].verdict).toBe("dangerous");
  });
});
