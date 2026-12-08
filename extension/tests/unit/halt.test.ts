// Phase 3, step 3.11. INV-6: halted means every tool fails the same way, and a broken read means halted.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { freshChrome } from "../helpers/setup";
import { HALTED_MESSAGE, assertNotHalted, clearHalt, readHalt, setHalt } from "../../src/policy/halt";

beforeEach(() => {
  freshChrome();
});

describe("halt flag", () => {
  it("starts not halted", async () => {
    expect((await readHalt()).halted).toBe(false);
    await expect(assertNotHalted()).resolves.toBeUndefined();
  });

  it("setHalt stores reason and time; assertNotHalted throws the generic message", async () => {
    await setHalt("Stop pressed");
    const s = await readHalt();
    expect(s.halted).toBe(true);
    expect(s.reason).toBe("Stop pressed");
    expect(typeof s.since).toBe("number");
    await expect(assertNotHalted()).rejects.toThrow(HALTED_MESSAGE);
  });

  it("the thrown message never carries the reason", async () => {
    await setHalt("password field on https://bank.example");
    await expect(assertNotHalted()).rejects.toThrow(/^Sprout is paused/);
    await assertNotHalted().catch((e: Error) => expect(e.message).not.toContain("bank"));
  });

  it("clearHalt resumes", async () => {
    await setHalt("x");
    await clearHalt();
    expect((await readHalt()).halted).toBe(false);
    await expect(assertNotHalted()).resolves.toBeUndefined();
  });

  it("a storage error reads as halted (fail closed)", async () => {
    vi.spyOn(chrome.storage.session, "get").mockRejectedValueOnce(new Error("boom"));
    expect((await readHalt()).halted).toBe(true);
  });

  it("a malformed stored value reads as halted", async () => {
    await chrome.storage.session.set({ halted: "yes" });
    expect((await readHalt()).halted).toBe(true);
  });
});

describe("BB-066: a flagged-page prompt lifts only its own halt", () => {
  it("the matching key clears it; another page's key and a Stop press do not", async () => {
    const h = await import("../../src/policy/halt");
    await h.setHalt("Page flagged: https://a.example/2", "key-2");
    await h.clearScanHalt("key-1");
    expect((await h.readHalt()).halted).toBe(true);
    await h.clearScanHalt("key-2");
    expect((await h.readHalt()).halted).toBe(false);
    await h.setHalt("Stopped by the user");
    await h.clearScanHalt("key-2");
    expect((await h.readHalt()).halted).toBe(true);
  });
});
