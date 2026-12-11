// BB-079 (2026-12-10, Nemotron session): a KojoCode tab vanished ("No tab with
// id 824806985") and came back under a new id whose every read timed out after
// 20 s. Chrome's Memory Saver discards background tabs (no page process, so CDP
// never answers) and can swap a tab for a new id. Sprout must say so plainly.
import { beforeEach, describe, expect, it } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { freshChrome } from "../helpers/setup";

const URL_ = "http://127.0.0.1:8787/form.html";
let fake: FakeChrome;
let tools: typeof import("../../src/tools/index");
const ctx = { agentKey: "" };
const call = (name: string, args: Record<string, unknown>) => tools.getToolHandler(name)!(args, ctx);

beforeEach(async () => {
  fake = freshChrome();
  await chrome.storage.local.set({ allowPrivateHosts: true, grants: { "http://127.0.0.1:8787": "act" } });
  tools = await import("../../src/tools/index");
  await import("../../src/lib/replaced-watch"); // background.ts imports it in the worker
});

describe("a tab Chrome replaced (BB-079)", () => {
  it("the old id names the new one", async () => {
    const oldId = await fake.addSproutTab(URL_);
    const newId = fake.replaceTab(oldId);
    await expect(call("read_page", { tabId: oldId })).rejects.toThrow(new RegExp(`replaced by tab ${newId}`));
  });

  it("an id that was never replaced keeps the plain error", async () => {
    await expect(call("read_page", { tabId: 9999 })).rejects.toThrow(/No tab with id 9999\. Call tabs_context/);
  });
});

describe("a discarded (asleep) tab (BB-079)", () => {
  it("a read says it is asleep instead of timing out, and never attaches", async () => {
    const tabId = await fake.addSproutTab(URL_);
    fake.tabs.get(tabId)!.discarded = true;
    await expect(call("read_page", { tabId })).rejects.toThrow(/asleep/);
    expect(fake.attached.has(tabId)).toBe(false);
  });

  it("tabs_context marks it", async () => {
    const tabId = await fake.addSproutTab(URL_);
    fake.tabs.get(tabId)!.discarded = true;
    const tabs = (await call("tabs_context", {})) as Array<{ tabId: number; asleep?: boolean }>;
    expect(tabs.find((t) => t.tabId === tabId)?.asleep).toBe(true);
  });

  it("navigate wakes it, then loads under the guard", async () => {
    const tabId = await fake.addSproutTab(URL_);
    fake.tabs.get(tabId)!.discarded = true;
    const out = (await call("navigate", { tabId, url: URL_ })) as { url: string };
    expect(out.url).toBe(URL_);
    expect(fake.tabs.get(tabId)!.discarded).toBe(false);
    expect(fake.chrome.tabs.update).toHaveBeenCalledWith(tabId, { url: "about:blank" });
  });
});
