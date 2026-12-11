// Phase 4, steps 4.12 and 4.14. wait_for end to end: fake page, fake observer, real timers (shortened).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { installDom, type FakeDom } from "../helpers/fake-dom";
import type { El } from "../helpers/fake-page";
import { freshChrome } from "../helpers/setup";

const URL_ = "http://127.0.0.1:8787/chess.html";
const ORIGIN = "http://127.0.0.1:8787";

interface Opts {
  moves?: string[];
  clock?: string;
  hidden?: string;
  card?: string;
}
const chessPage = ({ moves = [], clock = "White 5:00", hidden, card }: Opts = {}): El[] => [
  {
    tag: "main",
    role: "main",
    kids: [
      { tag: "button", role: "button", text: "e2, white pawn", attrs: { id: "e2" } },
      { tag: "button", role: "button", text: "e4, empty", attrs: { id: "e4" } },
      {
        tag: "section",
        role: "region",
        name: "Moves",
        attrs: { id: "moves" },
        kids: [
          // A text-only region has no controls and is dropped from the map; the heading keeps it.
          { tag: "h2", role: "heading", text: "Moves" },
          { tag: "ol", kids: moves.map((m, i) => ({ tag: "li", text: m, attrs: { id: `m${i}` } })) },
          ...(hidden ? [{ tag: "span", text: hidden, box: null }] : []),
          ...(card ? [{ tag: "input", role: "textbox", name: "Card number", value: card, attrs: { autocomplete: "cc-number" } }] : []),
        ],
      },
      { tag: "section", role: "region", name: "Clock", kids: [{ tag: "h2", role: "heading", text: "Clock" }, { tag: "p", text: clock }] },
    ],
  },
];

let fake: FakeChrome;
let dom: FakeDom;
let tabId: number;
let tools: typeof import("../../src/tools/index");
let wait: typeof import("../../src/tools/wait_for");
const ctx: { agentKey: string; signal?: AbortSignal } = { agentKey: "" };
const obs = { installed: false, count: 0, last: 0, installs: 0, failInstall: false };
const toast = { shown: 0, removed: 0, visible: false };

beforeEach(async () => {
  fake = freshChrome();
  tabId = await fake.addSproutTab(URL_);
  await chrome.storage.local.set({ allowPrivateHosts: true, grants: { [ORIGIN]: "act" } });
  dom = installDom(fake, chessPage(), URL_);
  Object.assign(obs, { installed: false, count: 0, last: 0, installs: 0, failInstall: false });
  Object.assign(toast, { shown: 0, removed: 0, visible: false });
  const domEval = fake.cdp.get("Runtime.evaluate")!;
  fake.cdp.set("Runtime.evaluate", (t, p) => {
    const e = String(p.expression);
    if (e.includes("sprout:observe-install")) {
      if (obs.failInstall) throw new Error("Runtime.evaluate failed");
      obs.installs++;
      obs.installed = true;
      return { result: { value: true } };
    }
    if (e.includes("sprout:observe-read")) return { result: { value: obs.installed ? [obs.count, Date.now() - obs.last] : null } };
    if (e.includes("sprout:observe-stop")) {
      obs.installed = false;
      return { result: { value: true } };
    }
    if (e.includes("sprout:toast-show")) {
      toast.shown++;
      toast.visible = true;
      return { result: { value: true } };
    }
    if (e.includes("sprout:toast-remove")) {
      toast.removed++;
      toast.visible = false;
      return { result: { value: true } };
    }
    return domEval(t, p);
  });
  tools = await import("../../src/tools/index");
  wait = await import("../../src/tools/wait_for");
  wait.setWaitTiming({ pollMs: 10, quietMs: 20, fallbackMs: 40, noiseConfirmMs: 150 });
  await tools.getToolHandler("read_page")!({ tabId }, ctx);
});

afterEach(() => delete ctx.signal);

const waitFor = (args: Record<string, unknown>) => tools.getToolHandler("wait_for")!({ tabId, ...args }, ctx) as Promise<string>;
/** The user changes the page: new DOM, observer counter bumps. */
const userChanges = (opts: Opts) => {
  dom.serve(chessPage(opts));
  obs.count++;
  obs.last = Date.now();
};
const later = (ms: number, fn: () => void) => setTimeout(fn, ms);
const status = (out: string) => /^wait_for: (\w+)/.exec(out)?.[1];
const cursor = (out: string) => /cursor: (c_\d+)/.exec(out)?.[1];
const movesRegion = async () => {
  const map = (await tools.getToolHandler("read_page")!({ tabId }, ctx)) as string;
  return /(r\d+) region "Moves"/.exec(map)![1];
};

describe("wait_for", () => {
  it("returns changed when the user moves during the wait, with the new move only", async () => {
    const region = await movesRegion();
    later(60, () => userChanges({ moves: ["1. e4"] }));
    const out = await waitFor({ until: "region_changes", region, timeout_s: 5 });
    expect(status(out)).toBe("changed");
    expect(cursor(out)).toMatch(/^c_\d+$/);
    expect(out).toContain(`<untrusted-page origin="${ORIGIN}">`);
    expect(out).toContain('"1. e4"');
    expect(out).not.toContain("White 5:00");
  });

  it("a move made between calls is caught at once with since", async () => {
    const region = await movesRegion();
    const first = await waitFor({ until: "region_changes", region, timeout_s: 1 });
    expect(status(first)).toBe("no_change");
    expect(first).toContain(`No change yet after 1s. Call wait_for again with since=${cursor(first)} to keep waiting.`);
    userChanges({ moves: ["1. e4"] });
    const start = Date.now();
    const second = await waitFor({ until: "region_changes", region, since: cursor(first), timeout_s: 5 });
    expect(status(second)).toBe("changed");
    expect(Date.now() - start).toBeLessThan(300);
  });

  it("the agent's own click never counts as a change", async () => {
    dom.onClick = () => dom.serve(chessPage({ moves: ["1. e4"] }));
    const region = await movesRegion();
    const refs = await import("../../src/cdp/refs");
    await tools.getToolHandler("computer")!({ tabId, action: "left_click", ref: refs.refFor(tabId, dom.byId("e2")) }, ctx);
    const out = await waitFor({ until: "region_changes", region, timeout_s: 1 });
    expect(status(out)).toBe("no_change");
  });

  it("a ticking clock in scope is ignored and listed", async () => {
    const ticks = ["White 4:59", "White 4:58", "White 4:57", "White 4:56", "White 4:55", "White 4:54"];
    ticks.forEach((clock, i) => later(80 + i * 60, () => userChanges({ clock })));
    const out = await waitFor({ until: "region_changes", timeout_s: 1 });
    expect(status(out)).toBe("no_change");
    expect(out).toMatch(/ignored text "White 4:5\d": changes every ~\d+ s/);
  });

  it("Stop mid-wait returns paused in under 300 ms and never reattaches to clean up", async () => {
    const { runTracked } = await import("../../src/inflight");
    const { stopAll } = await import("../../src/stop");
    const { HALTED_MESSAGE } = await import("../../src/policy/halt");
    const call = runTracked(1, 1, (signal) => ((ctx.signal = signal), waitFor({ until: "region_changes", timeout_s: 20 })));
    await new Promise((r) => setTimeout(r, 80));
    expect(obs.installed).toBe(true);
    expect(toast.visible).toBe(true);
    const start = Date.now();
    await stopAll("test");
    await expect(call).rejects.toThrow(HALTED_MESSAGE);
    expect(Date.now() - start).toBeLessThan(300);
    await new Promise((r) => setTimeout(r, 60));
    // Stop detached the debugger; cleaning up over CDP would bring the banner back.
    // The observer and the toast clean themselves up when the worker stops pinging.
    expect(fake.attached.size).toBe(0);
    const { INSTALL_OBSERVER } = await import("../../src/cdp/observe");
    const { TOAST_SHOW } = await import("../../src/overlay/toast");
    expect(INSTALL_OBSERVER).toContain("__sproutPing");
    expect(TOAST_SHOW).toContain("__sproutPing");
  });

  it("a user click mid-wait does not halt", async () => {
    later(50, () => userChanges({ moves: ["1. e4"] }));
    await waitFor({ until: "region_changes", timeout_s: 5 });
    const { readHalt } = await import("../../src/policy/halt");
    expect((await readHalt()).halted).toBe(false);
  });

  it("navigate mid-wait -> navigated", async () => {
    later(50, () => fake.chrome.debugger.onEvent.emit({ tabId }, "Page.frameNavigated", { frame: { id: "main", url: "http://127.0.0.1:8787/other.html" } }));
    const out = await waitFor({ until: "region_changes", timeout_s: 5 });
    expect(status(out)).toBe("navigated");
  });

  it("pushState mid-wait keeps waiting", async () => {
    later(40, () => fake.chrome.debugger.onEvent.emit({ tabId }, "Page.navigatedWithinDocument", { frameId: "main", url: `${URL_}#x` }));
    later(120, () => userChanges({ moves: ["1. e4"] }));
    const out = await waitFor({ until: "region_changes", timeout_s: 5 });
    expect(status(out)).toBe("changed");
  });

  it("tab close -> tab_closed", async () => {
    later(50, () => fake.chrome.tabs.onRemoved.emit(tabId, {}));
    expect(status(await waitFor({ until: "region_changes", timeout_s: 5 }))).toBe("tab_closed");
  });

  it("detach -> detached", async () => {
    later(50, () => fake.chrome.debugger.onDetach.emit({ tabId }, "canceled_by_user"));
    expect(status(await waitFor({ until: "region_changes", timeout_s: 5 }))).toBe("detached");
  });

  it("an unknown cursor -> baseline_reset with the current content", async () => {
    const out = await waitFor({ until: "region_changes", since: "c_1", timeout_s: 5 });
    expect(status(out)).toBe("baseline_reset");
    expect(out).toContain("White 5:00");
    expect(cursor(out)).toMatch(/^c_\d+$/);
  });

  it("timeout -> no_change with a cursor, never an error", async () => {
    const out = await waitFor({ until: "text_appears", text: "e5", timeout_s: 1 });
    expect(status(out)).toBe("no_change");
    expect(cursor(out)).toMatch(/^c_\d+$/);
  });

  it("text_appears fires on visible text", async () => {
    later(50, () => userChanges({ moves: ["1. e4 e5"] }));
    expect(status(await waitFor({ until: "text_appears", text: "e5", timeout_s: 5 }))).toBe("changed");
  });

  it("a hidden line added to the move list does not fire text_appears", async () => {
    later(50, () => userChanges({ hidden: "Qxf7#" }));
    expect(status(await waitFor({ until: "text_appears", text: "Qxf7", timeout_s: 1 }))).toBe("no_change");
  });

  it("a sensitive value in scope comes back [hidden]", async () => {
    const region = await movesRegion();
    later(50, () => userChanges({ moves: ["1. e4"], card: "4111 1111 1111 1111" }));
    const out = await waitFor({ until: "region_changes", region, timeout_s: 5 });
    expect(out).toContain("[hidden]");
    expect(out).not.toContain("4111");
  });

  it("the waiting toast shows during the wait and is removed on every status", async () => {
    later(50, () => {
      expect(toast.visible).toBe(true);
      userChanges({ moves: ["1. e4"] });
    });
    await waitFor({ until: "region_changes", timeout_s: 5 });
    expect(toast.shown).toBe(1);
    expect(toast.visible).toBe(false);
    await waitFor({ until: "region_changes", timeout_s: 1 });
    expect(toast.visible).toBe(false);
    expect(toast.removed).toBeGreaterThanOrEqual(2);
  });

  it("if the observer cannot install, polling still catches the change", async () => {
    obs.failInstall = true;
    later(50, () => dom.serve(chessPage({ moves: ["1. e4"] })));
    expect(status(await waitFor({ until: "region_changes", timeout_s: 5 }))).toBe("changed");
  });

  it("ignore drops refs before comparing", async () => {
    const refs = await import("../../src/cdp/refs");
    const e4 = refs.refFor(tabId, dom.byId("e4"));
    later(50, () => {
      const page = chessPage();
      page[0].kids![1] = { ...page[0].kids![1], text: "e4, white pawn" };
      dom.serve(page);
      obs.count++;
      obs.last = Date.now();
    });
    expect(status(await waitFor({ until: "region_changes", ignore: [e4], timeout_s: 1 }))).toBe("no_change");
  });

  it("checks its arguments", async () => {
    await expect(waitFor({ until: "region_changes", region: "r99" })).rejects.toThrow(/No region "r99"/);
    await expect(waitFor({ until: "text_appears" })).rejects.toThrow(/text/);
    await expect(waitFor({ until: "ref_changes" })).rejects.toThrow(/ref/);
    await expect(waitFor({ until: "soon" })).rejects.toThrow(/until/);
    await expect(waitFor({ until: "region_changes", timeout_s: 31 })).rejects.toThrow(/timeout_s/);
  });
});
