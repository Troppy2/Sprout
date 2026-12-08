import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { freshChrome } from "../helpers/setup";
import type { Tier } from "../../src/policy/grants";

const grants = new Map<string, Tier>();
let halted = false;

vi.mock("../../src/policy/grants", async () => {
  const TIER_RANK = { none: 0, look: 1, act: 2 };
  return {
    TIER_RANK,
    originKey: (url: string) => {
      try {
        const u = new URL(url);
        return u.protocol === "http:" || u.protocol === "https:" ? u.origin : null;
      } catch {
        return null;
      }
    },
    tierFor: async (origin: string) => grants.get(origin) ?? "none",
    setTier: async (origin: string, tier: Tier) => void grants.set(origin, tier),
  };
});

vi.mock("../../src/policy/halt", () => ({
  HALTED_MESSAGE: "Sprout is paused, waiting for the user. Do not retry until the user says to continue.",
  assertNotHalted: async () => {
    if (halted) throw new Error("Sprout is paused, waiting for the user. Do not retry until the user says to continue.");
  },
}));

let fake: FakeChrome;
let gateModule: typeof import("../../src/policy/gate");
const ctx = { agentKey: "opencode#1" };

beforeEach(async () => {
  grants.clear();
  halted = false;
  fake = freshChrome();
  gateModule = await import("../../src/policy/gate");
});

afterEach(() => vi.unstubAllGlobals());

async function agentTab(url: string): Promise<number> {
  const { addTabToAgentGroup } = await import("../../src/lib/group");
  const tab = await fake.chrome.tabs.create({ url });
  await addTabToAgentGroup(tab.id!, ctx.agentKey);
  return tab.id!;
}

describe("classify", () => {
  it("maps known tools and splits computer by action", () => {
    const { classify } = gateModule;
    expect(classify("ping", {})).toBe("meta");
    expect(classify("tabs_create", {})).toBe("navigate");
    expect(classify("read_page", {})).toBe("look");
    expect(classify("computer", { action: "screenshot" })).toBe("look");
    expect(classify("computer", { action: "left_click" })).toBe("act");
    expect(classify("computer", {})).toBe("act");
    expect(classify("rm_rf", {})).toBeUndefined();
  });
});

describe("gate", () => {
  it("refuses an unknown tool", async () => {
    await expect(gateModule.gate("rm_rf", {}, ctx)).rejects.toThrow(/unknown tool/i);
  });

  it("lets ping and tabs_context through with no grants", async () => {
    await expect(gateModule.gate("ping", {}, ctx)).resolves.toBeUndefined();
    await expect(gateModule.gate("tabs_context", {}, ctx)).resolves.toBeUndefined();
  });

  it("halted refuses everything first, even meta tools", async () => {
    halted = true;
    await expect(gateModule.gate("ping", {}, ctx)).rejects.toThrow(/paused/);
  });

  it("a screenshot with no grant throws needs_grant and opens one approve window", async () => {
    const tabId = await agentTab("https://example.com/a");
    const call = gateModule.gate("computer", { tabId, action: "screenshot" }, ctx);
    await expect(call).rejects.toMatchObject({ code: "needs_grant", origin: "https://example.com", needed: "look" });
    await expect(gateModule.gate("computer", { tabId, action: "screenshot" }, ctx)).rejects.toMatchObject({ code: "needs_grant" });
    expect(fake.chrome.windows.create).toHaveBeenCalledTimes(1);
    const url = String((fake.chrome.windows.create.mock.calls[0] as [{ url: string }])[0].url);
    expect(url).toContain("approve/approve.html?");
    expect(new URL(url, "chrome-extension://x/").searchParams.get("origin")).toBe("https://example.com");
  });

  it("closing the approve window lets the next refusal open a new one", async () => {
    const tabId = await agentTab("https://example.com/");
    await gateModule.gate("computer", { tabId, action: "screenshot" }, ctx).catch(() => {});
    const [winId] = [...fake.openWindows.keys()];
    await fake.chrome.windows.remove(winId);
    await gateModule.gate("computer", { tabId, action: "screenshot" }, ctx).catch(() => {});
    expect(fake.chrome.windows.create).toHaveBeenCalledTimes(2);
  });

  it("look passes a screenshot; a click with only look asks for act", async () => {
    const tabId = await agentTab("https://example.com/");
    grants.set("https://example.com", "look");
    await expect(gateModule.gate("computer", { tabId, action: "screenshot" }, ctx)).resolves.toBeUndefined();
    await expect(gateModule.gate("computer", { tabId, action: "left_click" }, ctx)).rejects.toMatchObject({ needed: "act" });
  });

  it("a tab outside the caller's group is refused before any grant check", async () => {
    const tabId = await agentTab("https://example.com/");
    grants.set("https://example.com", "act");
    await expect(gateModule.gate("computer", { tabId, action: "screenshot" }, { agentKey: "codex#1" })).rejects.toThrow(/another agent/);
  });

  it("navigate to an ungranted origin throws before the tab moves", async () => {
    const tabId = await agentTab("https://example.com/");
    grants.set("https://example.com", "act");
    await expect(gateModule.gate("navigate", { tabId, url: "https://evil.test/x" }, ctx)).rejects.toMatchObject({
      code: "needs_grant",
      origin: "https://evil.test",
    });
    expect(fake.tabs.get(tabId)?.url).toBe("https://example.com/");
  });

  it("navigate back/forward and about:blank need no target grant (re-checked after landing)", async () => {
    const tabId = await agentTab("https://example.com/");
    await expect(gateModule.gate("navigate", { tabId, url: "back" }, ctx)).resolves.toBeUndefined();
    await expect(gateModule.gate("tabs_create", {}, ctx)).resolves.toBeUndefined();
    await expect(gateModule.gate("tabs_create", { url: "about:blank" }, ctx)).resolves.toBeUndefined();
  });

  it("tabs_create with a URL needs look on that URL", async () => {
    await expect(gateModule.gate("tabs_create", { url: "https://news.test/" }, ctx)).rejects.toMatchObject({ needed: "look" });
    grants.set("https://news.test", "look");
    await expect(gateModule.gate("tabs_create", { url: "https://news.test/" }, ctx)).resolves.toBeUndefined();
  });

  it("an about:blank tab can be screenshotted without a grant", async () => {
    const tabId = await agentTab("about:blank");
    await expect(gateModule.gate("computer", { tabId, action: "screenshot" }, ctx)).resolves.toBeUndefined();
  });
});

describe("origin pinning in the gate (3.13)", () => {
  it("after a read on A, navigate to granted B asks once and opens a move prompt", async () => {
    grants.set("https://a.example", "look");
    grants.set("https://b.example", "look");
    const tabId = await agentTab("https://a.example/");
    const { markRead } = await import("../../src/policy/taint");
    await markRead(ctx.agentKey, "https://a.example");
    await expect(gateModule.gate("navigate", { tabId, url: "https://b.example/x" }, ctx)).rejects.toMatchObject({
      code: "needs_confirm",
    });
    expect([...fake.openWindows.values()].some((u) => u.includes("need=move") && u.includes("from=https%3A%2F%2Fa.example"))).toBe(true);
  });

  it("navigating within the read origin does not ask", async () => {
    grants.set("https://a.example", "look");
    const tabId = await agentTab("https://a.example/");
    const { markRead } = await import("../../src/policy/taint");
    await markRead(ctx.agentKey, "https://a.example");
    await expect(gateModule.gate("navigate", { tabId, url: "https://a.example/next" }, ctx)).resolves.toBeUndefined();
  });

  it("after acceptMove, the move passes", async () => {
    grants.set("https://b.example", "look");
    const { markRead, acceptMove } = await import("../../src/policy/taint");
    await markRead(ctx.agentKey, "https://a.example");
    await acceptMove(ctx.agentKey, "https://b.example");
    await expect(gateModule.gate("tabs_create", { url: "https://b.example/" }, ctx)).resolves.toBeUndefined();
  });

  it("the grant is still checked first: no grant on B means needs_grant, not a move prompt", async () => {
    const { markRead } = await import("../../src/policy/taint");
    await markRead(ctx.agentKey, "https://a.example");
    await expect(gateModule.gate("tabs_create", { url: "https://b.example/" }, ctx)).rejects.toMatchObject({ code: "needs_grant" });
  });
});

describe("the gate waits for the user's answer (no re-prompt needed)", () => {
  /** After the window opens, act as the user does `ms` later. */
  function userAnswers(ms: number, act: (windowId: number) => void | Promise<void>) {
    const create = fake.chrome.windows.create;
    create.mockImplementationOnce(async (info: { url?: string }) => {
      const id = 900 + fake.openWindows.size;
      fake.openWindows.set(id, info.url ?? "");
      setTimeout(() => void act(id), ms);
      return { id };
    });
  }

  beforeEach(() => gateModule.setAnswerWaitMs(400));

  it("Allow in the window lets the same call continue", async () => {
    const tabId = await agentTab("https://a.example/");
    userAnswers(50, async () => {
      grants.set("https://a.example", "look");
      await chrome.storage.local.set({ grants: { "https://a.example": "look" } });
    });
    await expect(gateModule.gate("computer", { tabId, action: "screenshot" }, ctx)).resolves.toBeUndefined();
  });

  it("closing the window (Deny) fails fast with a clear message", async () => {
    const tabId = await agentTab("https://a.example/");
    userAnswers(30, (id) => fake.chrome.windows.remove(id));
    const started = Date.now();
    await expect(gateModule.gate("computer", { tabId, action: "screenshot" }, ctx)).rejects.toThrow(/declined/);
    expect(Date.now() - started).toBeLessThan(300);
  });

  it("no answer in time still throws needs_grant", async () => {
    const tabId = await agentTab("https://a.example/");
    await expect(gateModule.gate("computer", { tabId, action: "screenshot" }, ctx)).rejects.toMatchObject({ code: "needs_grant" });
  });

  it("Allow once on a move prompt lets the navigation continue", async () => {
    grants.set("https://a.example", "look");
    grants.set("https://b.example", "look");
    const tabId = await agentTab("https://a.example/");
    const { markRead, acceptMove } = await import("../../src/policy/taint");
    await markRead(ctx.agentKey, "https://a.example");
    userAnswers(50, () => acceptMove(ctx.agentKey, "https://b.example"));
    await expect(gateModule.gate("navigate", { tabId, url: "https://b.example/x" }, ctx)).resolves.toBeUndefined();
  });
});

describe("review fixes (phase 3 review, 2026-12-07)", () => {
  function windowCreates(act: (id: number) => void | Promise<void>) {
    fake.chrome.windows.create.mockImplementationOnce(async (info: { url?: string }) => {
      const id = 950 + fake.openWindows.size;
      fake.openWindows.set(id, info.url ?? "");
      setTimeout(() => void act(id), 20);
      return { id };
    });
  }

  it("BB-052: back onto an ungranted origin needs a grant", async () => {
    grants.set("https://a.example", "look");
    const tabId = await agentTab("https://evil.example/");
    fake.tabs.get(tabId)!.history = ["https://evil.example/", "https://a.example/"];
    fake.tabs.get(tabId)!.url = "https://a.example/";
    await expect(gateModule.gate("navigate", { tabId, url: "back" }, ctx)).rejects.toMatchObject({ code: "needs_grant", origin: "https://evil.example" });
  });

  it("BB-052: back after a read onto another granted origin asks the move confirm", async () => {
    grants.set("https://a.example", "look");
    grants.set("https://b.example", "look");
    const tabId = await agentTab("https://b.example/");
    fake.tabs.get(tabId)!.history = ["https://b.example/", "https://a.example/"];
    fake.tabs.get(tabId)!.url = "https://a.example/";
    const { markRead } = await import("../../src/policy/taint");
    await markRead(ctx.agentKey, "https://a.example");
    await expect(gateModule.gate("navigate", { tabId, url: "back" }, ctx)).rejects.toMatchObject({ code: "needs_confirm" });
  });

  it("BB-053: one deadline for the whole call, not 30 s per prompt", async () => {
    gateModule.setAnswerWaitMs(5_000);
    const tabId = await agentTab("https://a.example/");
    const started = Date.now();
    await expect(
      gateModule.gate("computer", { tabId, action: "screenshot" }, { ...ctx, deadline: Date.now() + 100 }),
    ).rejects.toMatchObject({ code: "needs_grant" });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("BB-054: a halt set while the call waited refuses the call", async () => {
    gateModule.setAnswerWaitMs(500);
    const tabId = await agentTab("https://a.example/");
    windowCreates(() => {
      halted = true;
      grants.set("https://a.example", "look");
    });
    await expect(gateModule.gate("computer", { tabId, action: "screenshot" }, ctx)).rejects.toThrow(/^Sprout is paused/);
  });

  it("BB-055: a tab with no committed url is checked by its pending url", async () => {
    const tabId = await agentTab("https://a.example/");
    fake.tabs.get(tabId)!.url = "";
    (fake.tabs.get(tabId) as { pendingUrl?: string }).pendingUrl = "https://evil.example/";
    await expect(gateModule.gate("computer", { tabId, action: "screenshot" }, ctx)).rejects.toMatchObject({ code: "needs_grant", origin: "https://evil.example" });
  });

  it("BB-056: an open look window is not reused for an act request", async () => {
    gateModule.setAnswerWaitMs(60);
    const tabId = await agentTab("https://a.example/");
    await gateModule.gate("computer", { tabId, action: "screenshot" }, ctx).catch(() => {});
    await gateModule.gate("computer", { tabId, action: "left_click" }, ctx).catch(() => {});
    const urls = [...fake.openWindows.values()];
    expect(urls.some((u) => u.includes("need=look"))).toBe(true);
    expect(urls.some((u) => u.includes("need=act"))).toBe(true);
  });

  it("BB-056: a window that fails to open fails fast and does not claim one is open", async () => {
    gateModule.setAnswerWaitMs(5_000);
    const tabId = await agentTab("https://a.example/");
    fake.chrome.windows.create.mockRejectedValueOnce(new Error("no window"));
    const started = Date.now();
    const err = await gateModule.gate("computer", { tabId, action: "screenshot" }, ctx).catch((e: Error) => e);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(String(err)).not.toMatch(/window is open/);
  });
});
