// Phase 3, step 3.1. Cases from the user's first draft, turned into real assertions.
import { beforeEach, describe, expect, it } from "vitest";
import { freshChrome } from "../helpers/setup";
import { originKey, readGrants, tierFor, setTier } from "../../src/policy/grants";

beforeEach(() => {
  freshChrome();
});

describe("originKey", () => {
  it.each([
    ["https://example.com/path", "https://example.com"],
    ["http://example.com/path", "http://example.com"],
    ["https://example.com:8080/path", "https://example.com:8080"],
    ["https://a.com/x?y", "https://a.com"],
  ])("%s -> %s", (url, expected) => {
    expect(originKey(url)).toBe(expected);
  });

  it.each(["about:blank", "file:///c", "chrome://settings", "javascript:alert(1)", "not a url", ""])(
    "%s -> null (no grant possible)",
    (url) => {
      expect(originKey(url)).toBeNull();
    },
  );
});

describe("readGrants", () => {
  it("reads the stored map", async () => {
    await chrome.storage.local.set({ grants: { "https://example.com": "look", "https://another.com": "act" } });
    expect(await readGrants()).toEqual({ "https://example.com": "look", "https://another.com": "act" });
  });

  it("drops malformed values (fail closed)", async () => {
    await chrome.storage.local.set({
      grants: { "https://ok.com": "look", "https://root.com": "root", "https://n.com": 2, "https://none.com": "none" },
    });
    expect(await readGrants()).toEqual({ "https://ok.com": "look" });
  });

  it("returns {} when the stored value is not an object", async () => {
    await chrome.storage.local.set({ grants: ["https://a.com"] });
    expect(await readGrants()).toEqual({});
    await chrome.storage.local.set({ grants: "act" });
    expect(await readGrants()).toEqual({});
  });
});

describe("tierFor / setTier", () => {
  it("returns the tier, or none if missing", async () => {
    await chrome.storage.local.set({ grants: { "https://example.com": "look", "https://another.com": "act" } });
    expect(await tierFor("https://example.com")).toBe("look");
    expect(await tierFor("https://another.com")).toBe("act");
    expect(await tierFor("https://missing.com")).toBe("none");
  });

  it("a stored 'root' tier reads as none", async () => {
    await chrome.storage.local.set({ grants: { "https://x.com": "root" } });
    expect(await tierFor("https://x.com")).toBe("none");
  });

  it("set then clear", async () => {
    await setTier("https://example.com", "act");
    expect(await tierFor("https://example.com")).toBe("act");
    await setTier("https://example.com", "none");
    expect(await tierFor("https://example.com")).toBe("none");
    expect(await readGrants()).toEqual({});
  });

  it("does not inherit Object.prototype keys", async () => {
    expect(await tierFor("constructor")).toBe("none");
    expect(await tierFor("__proto__")).toBe("none");
  });
});
