// Phase 5 (5.1 to 5.3, visuals): the glow, the agent cursor, the label-only pill.
// The injected script runs against a tiny fake DOM in a sandbox; the worker
// side runs against the fake chrome.
// @ts-expect-error plain .mjs test helper, no types
import { readText } from "../helpers/read-text.mjs";

const overlayCss: string = readText("src/overlay/overlay.css");
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { freshChrome } from "../helpers/setup";

// ---------- a tiny DOM, just enough for the overlay script ----------

interface Anim {
  keyframes: unknown[];
  opts: { duration?: number; easing?: string };
}

class FakeEl {
  tagName: string;
  attrs = new Map<string, string>();
  children: FakeEl[] = [];
  parent: FakeEl | FakeRoot | null = null;
  className = "";
  textContent = "";
  shadow: FakeRoot | null = null;
  shadowMode = "";
  animations: Anim[] = [];
  hostAttrWrites = 0;
  constructor(tag: string, private doc: FakeDoc) {
    this.tagName = tag.toUpperCase();
  }
  // Like Gmail (Trusted Types): inserting raw HTML throws (BB-083).
  set innerHTML(_v: string) {
    throw new TypeError("This document requires 'TrustedHTML' assignment.");
  }
  get classList() {
    const list = () => this.className.split(/\s+/).filter(Boolean);
    return {
      add: (c: string) => {
        if (!list().includes(c)) this.className = [...list(), c].join(" ");
      },
      remove: (c: string) => {
        this.className = list().filter((x) => x !== c).join(" ");
      },
      toggle: (c: string, on: boolean) => {
        if (on) this.classList.add(c);
        else this.classList.remove(c);
      },
      contains: (c: string) => list().includes(c),
    };
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, String(v));
    if (this.shadow && this.isConnected) this.hostAttrWrites++;
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  attachShadow({ mode }: { mode: string }) {
    this.shadowMode = mode;
    this.shadow = new FakeRoot();
    return this.shadow;
  }
  appendChild(c: FakeEl) {
    c.parent = this;
    this.children.push(c);
    return c;
  }
  append(...cs: FakeEl[]) {
    for (const c of cs) this.appendChild(c);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((x) => x !== this);
    this.parent = null;
  }
  get isConnected(): boolean {
    let p: FakeEl | FakeRoot | null = this.parent;
    while (p) {
      if (p === this.doc.documentElement) return true;
      if (p instanceof FakeRoot) return true; // inside a connected shadow root (good enough here)
      p = p.parent;
    }
    return false;
  }
  animate(keyframes: unknown[], opts: Anim["opts"]) {
    this.animations.push({ keyframes, opts });
    return { finished: Promise.resolve(), cancel() {} };
  }
}

class FakeRoot {
  children: FakeEl[] = [];
  parent = null;
  appendChild(c: FakeEl) {
    c.parent = this;
    this.children.push(c);
    return c;
  }
  append(...cs: FakeEl[]) {
    for (const c of cs) this.appendChild(c);
  }
}

class FakeDoc {
  documentElement: FakeEl;
  body: FakeEl;
  textNodes = 0;
  constructor() {
    this.documentElement = new FakeEl("html", this);
    this.body = new FakeEl("body", this);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string) {
    return new FakeEl(tag, this);
  }
  createElementNS(_ns: string, tag: string) {
    return new FakeEl(tag, this);
  }
  createTextNode() {
    this.textNodes++;
    return new FakeEl("#text", this);
  }
}

interface Page {
  doc: FakeDoc;
  g: Record<string, any>;
  run: (expr: string) => unknown;
  now: { t: number };
  ticks: Array<() => void>;
  tick: (ms: number) => void;
  reducedMotion: { on: boolean };
}

function makePage(): Page {
  const doc = new FakeDoc();
  const now = { t: 1_000_000 };
  const ticks: Array<() => void> = [];
  const reducedMotion = { on: false };
  const g: Record<string, any> = {
    document: doc,
    Date: { now: () => now.t },
    setInterval: (fn: () => void) => ticks.push(fn),
    clearInterval: () => {},
    matchMedia: (q: string) => ({ matches: q.includes("reduced-motion") && reducedMotion.on }),
    JSON,
    Math,
    String,
  };
  g.globalThis = g;
  // Script globals resolve to the fake page, not Node's.
  const run = (expr: string) =>
    new Function("globalThis", "document", "Date", "setInterval", "clearInterval", "matchMedia", `return ${expr};`)(
      g,
      g.document,
      g.Date,
      g.setInterval,
      g.clearInterval,
      g.matchMedia,
    );
  const tick = (ms: number) => {
    now.t += ms;
    for (const fn of [...ticks]) fn();
  };
  return { doc, g, run, now, ticks, tick, reducedMotion };
}

function hostOf(p: Page): FakeEl | undefined {
  return p.doc.documentElement.children.find((c) => c.tagName === "SPROUT-OVERLAY");
}

function find(root: FakeRoot | FakeEl, cls: string): FakeEl | undefined {
  for (const c of root.children) {
    if (c.classList.contains(cls)) return c;
    const deep = find(c, cls);
    if (deep) return deep;
  }
  return undefined;
}

// ---------- tests ----------

let fake: FakeChrome;
let ov: typeof import("../../src/overlay/overlay");

beforeEach(async () => {
  fake = freshChrome();
  ov = await import("../../src/overlay/overlay");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("overlay script (injected)", () => {
  it("builds one closed, aria-hidden, click-through host on <html>, not <body>", () => {
    const p = makePage();
    expect(p.run(ov.overlayScript("busy", "codex"))).toBe(true);
    const host = hostOf(p)!;
    expect(host).toBeDefined();
    expect(host.shadowMode).toBe("closed");
    expect(host.getAttribute("aria-hidden")).toBe("true");
    const style = host.getAttribute("style")!;
    expect(style).toMatch(/pointer-events:\s*none\s*!important/);
    expect(style).toMatch(/display:\s*block\s*!important/);
    expect(style).toMatch(/position:\s*fixed\s*!important/);
    expect(p.doc.body.children).toHaveLength(0);
  });

  it("is idempotent: a second call reuses the host", () => {
    const p = makePage();
    p.run(ov.overlayScript("busy", "codex"));
    p.run(ov.overlayScript("idle", "codex"));
    p.run(ov.overlayScript("busy", "codex"));
    expect(p.doc.documentElement.children.filter((c) => c.tagName === "SPROUT-OVERLAY")).toHaveLength(1);
  });

  it("re-creates the host when the page removed it", () => {
    const p = makePage();
    p.run(ov.overlayScript("busy", "codex"));
    hostOf(p)!.remove();
    p.run(ov.overlayScript("busy", "codex"));
    expect(hostOf(p)).toBeDefined();
  });

  it("creates no text nodes: page reads never see the overlay's words", () => {
    const p = makePage();
    p.run(ov.overlayScript("busy", "codex"));
    expect(p.doc.textNodes).toBe(0);
    const root = hostOf(p)!.shadow!;
    const texts = root.children.flatMap(function all(c: FakeEl): FakeEl[] {
      return [c, ...c.children.flatMap(all)];
    });
    // Only the <style> element carries text.
    expect(texts.filter((c) => c.textContent && c.tagName !== "STYLE")).toHaveLength(0);
  });

  it("busy and idle switch a class inside the shadow root, never the host's attributes", () => {
    const p = makePage();
    p.run(ov.overlayScript("busy", "codex"));
    const host = hostOf(p)!;
    const frame = find(host.shadow!, "frame")!;
    expect(frame.classList.contains("busy")).toBe(true);
    p.run(ov.overlayScript("idle", "codex"));
    expect(frame.classList.contains("busy")).toBe(false);
    expect(frame.classList.contains("idle")).toBe(true);
    // The wait_for MutationObserver watches the document; host attribute changes would count as page changes.
    expect(host.hostAttrWrites).toBe(0);
  });

  it("busy decays to idle when the worker stops pinging (Stop detached it)", () => {
    const p = makePage();
    p.run(ov.overlayScript("busy", "codex"));
    const frame = find(hostOf(p)!.shadow!, "frame")!;
    p.tick(ov.OVERLAY_BUSY_MS - 100);
    expect(frame.classList.contains("busy")).toBe(true);
    p.tick(200);
    expect(frame.classList.contains("busy")).toBe(false);
  });

  it("removes itself when not pinged for the expiry (debugger idle detach), with no CDP call", () => {
    const p = makePage();
    p.run(ov.overlayScript("idle", "codex"));
    p.tick(ov.OVERLAY_EXPIRE_MS - 1000);
    expect(hostOf(p)).toBeDefined();
    p.tick(2000);
    expect(hostOf(p)).toBeUndefined();
    expect(p.g.__sproutOverlay).toBeFalsy();
    // The observer can still tell the removed node was ours.
    expect(p.g.__sproutOverlayGone).toBeDefined();
  });

  it("the cursor label is an attribute read by CSS, set to the agent name", () => {
    const p = makePage();
    p.run(ov.overlayScript("busy", "codex"));
    const tag = find(hostOf(p)!.shadow!, "tag")!;
    expect(tag.getAttribute("data-label")).toBe("codex");
    p.run(ov.overlayScript("busy", "opencode"));
    expect(tag.getAttribute("data-label")).toBe("opencode");
  });

  it("an agent name cannot break out of the script", () => {
    const p = makePage();
    const evil = `"); globalThis.pwned = 1; ("`;
    p.run(ov.overlayScript("busy", evil));
    expect(p.g.pwned).toBeUndefined();
  });

  it("hides the pill while the waiting toast is up, so they never overlap", () => {
    const p = makePage();
    p.run(ov.overlayScript("busy", "codex"));
    const frame = find(hostOf(p)!.shadow!, "frame")!;
    expect(frame.classList.contains("toast")).toBe(false);
    p.g.__sproutToast = { isConnected: true };
    p.run(ov.overlayScript("busy", "codex"));
    expect(frame.classList.contains("toast")).toBe(true);
    p.g.__sproutToast = null;
    p.tick(500);
    expect(frame.classList.contains("toast")).toBe(false);
  });

  it("the pill holds a plant drawing (an SVG with no text) next to its generated words", () => {
    const p = makePage();
    p.run(ov.overlayScript("busy", "codex"));
    const pill = find(hostOf(p)!.shadow!, "pill")!;
    const plant = find(pill, "plant")!;
    expect(tags(plant)).toContain("SVG");
    expect(tags(plant)).toContain("PATH");
    expect(tags(plant)).not.toContain("TEXT");
  });

  it("the pill is plain white with ink text, and the plant sways (still under reduced motion)", () => {
    expect(overlayCss).toMatch(/\.pill\s*\{[^}]*background:\s*var\(--surface\)/);
    expect(overlayCss).toMatch(/\.pill\s*\{[^}]*color:\s*var\(--ink\)/);
    expect(overlayCss).not.toMatch(/\.pill::before/);
    expect(overlayCss).toMatch(/\.plant[^{]*\{[^}]*animation:\s*sway/);
    expect(overlayCss).toMatch(/@keyframes sway/);
    expect(overlayCss).toMatch(/prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.plant[\s\S]*animation:\s*none/);
  });

  it("the pill has no button: nothing in the overlay takes clicks", () => {
    const css = overlayCss;
    expect(css).not.toMatch(/pointer-events:\s*auto/);
    const p = makePage();
    p.run(ov.overlayScript("busy", "codex"));
    const all = hostOf(p)!.shadow!.children.flatMap(function all(c: FakeEl): FakeEl[] {
      return [c, ...c.children.flatMap(all)];
    });
    expect(all.some((c) => c.tagName === "BUTTON")).toBe(false);
  });
});

describe("agent cursor (injected)", () => {
  it("stays hidden until the first move", () => {
    const p = makePage();
    p.run(ov.overlayScript("busy", "codex"));
    const cursor = find(hostOf(p)!.shadow!, "cursor")!;
    expect(cursor.classList.contains("placed")).toBe(false);
    p.run(ov.cursorScript(100, 200, false));
    expect(cursor.classList.contains("placed")).toBe(true);
  });

  it("glides about 250 ms ease-out to the target", () => {
    const p = makePage();
    p.run(ov.overlayScript("busy", "codex"));
    p.run(ov.cursorScript(10, 20, false));
    p.run(ov.cursorScript(300, 400, false));
    const cursor = find(hostOf(p)!.shadow!, "cursor")!;
    const last = cursor.animations.at(-1)!;
    expect(last.opts.duration).toBe(ov.CURSOR_GLIDE_MS);
    expect(ov.CURSOR_GLIDE_MS).toBeGreaterThanOrEqual(200);
    expect(ov.CURSOR_GLIDE_MS).toBeLessThanOrEqual(300);
    expect(last.opts.easing).toBe("ease-out");
    expect(JSON.stringify(last.keyframes.at(-1))).toContain("translate(300px, 400px)");
  });

  it("jumps with no glide when the user prefers reduced motion", () => {
    const p = makePage();
    p.reducedMotion.on = true;
    p.run(ov.overlayScript("busy", "codex"));
    p.run(ov.cursorScript(300, 400, false));
    const cursor = find(hostOf(p)!.shadow!, "cursor")!;
    expect(cursor.animations.at(-1)!.opts.duration).toBe(0);
  });

  it("pulses a ripple on click", () => {
    const p = makePage();
    p.run(ov.overlayScript("busy", "codex"));
    p.run(ov.cursorScript(50, 60, true));
    const ripple = find(hostOf(p)!.shadow!, "ripple")!;
    expect(ripple.animations.length).toBeGreaterThan(0);
  });

  it("does nothing (and does not throw) when the overlay is missing", () => {
    const p = makePage();
    expect(p.run(ov.cursorScript(50, 60, true))).toBe(false);
  });

  it("rejects non-finite coordinates", () => {
    expect(() => ov.cursorScript(Number.NaN, 1, false)).toThrow();
  });
});

describe("overlay styles", () => {
  const css = overlayCss;

  it("uses tokens only: no hex colors", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  it("breathes while busy and stops for reduced motion", () => {
    expect(css).toMatch(/\.busy\s+\.glow[^}]*animation/);
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce/);
  });

  it("the pill shows whenever the overlay is up (busy or idle), and its words are generated content", () => {
    // Agents spend most of their time between calls: a busy-only pill was almost never on screen.
    expect(css).toMatch(/\.pill\s*\{[^}]*display:\s*flex/);
    expect(css).not.toMatch(/\.busy\s+\.pill\s*\{/);
    expect(css).toMatch(/content:\s*"Sprout is working"/);
    expect(css).toMatch(/content:\s*attr\(data-label\)/);
  });
});

describe("overlay label", () => {
  it("is the MCP client name, cleaned and capped, with Sprout as the fallback", () => {
    expect(ov.overlayLabel("codex")).toBe("codex");
    expect(ov.overlayLabel("  opencode  ")).toBe("opencode");
    expect(ov.overlayLabel("")).toBe("Sprout");
    expect(ov.overlayLabel(undefined)).toBe("Sprout");
    expect(ov.overlayLabel("a\u0000b\nc")).toBe("abc");
    expect(ov.overlayLabel("x".repeat(80))).toHaveLength(24);
  });

  it("takes the tab from the tool args", () => {
    expect(ov.overlayTabId({ tabId: 7 })).toBe(7);
    expect(ov.overlayTabId({ tabId: "7" })).toBeUndefined();
    expect(ov.overlayTabId({})).toBeUndefined();
    expect(ov.overlayTabId(null)).toBeUndefined();
  });
});

describe("withOverlay (worker hook around a tool call)", () => {
  let evals: string[];
  let tabId: number;

  beforeEach(async () => {
    evals = [];
    tabId = await fake.addSproutTab("http://127.0.0.1:8787/read.html");
    fake.cdp.set("Page.getFrameTree", () => ({ frameTree: { frame: { id: "main" } } }));
    fake.cdp.set("Page.createIsolatedWorld", () => ({ executionContextId: 5 }));
    fake.cdp.set("Runtime.evaluate", (_t, params) => {
      evals.push(String(params.expression));
      return { result: { value: true } };
    });
    attach = await import("../../src/cdp/attach");
    // The tool's own CDP use attaches the tab; the overlay never attaches on its own.
    await attach.ensureAttached(tabId);
  });

  let attach: typeof import("../../src/cdp/attach");
  const shows = (state: string) => evals.filter((e) => e.includes("sprout:overlay-show") && e.includes(`/*state:${state}*/`));

  it("returns the tool's result and shows busy, then idle", async () => {
    const out = await ov.withOverlay(tabId, "codex", undefined, async () => {
      await new Promise((r) => setTimeout(r, 10));
      return 42;
    });
    expect(out).toBe(42);
    await vi.waitFor(() => expect(shows("idle").length).toBe(1));
    expect(shows("busy").length).toBeGreaterThanOrEqual(1);
  });

  it("never fails or changes the tool call when the overlay cannot be shown", async () => {
    fake.cdp.set("Runtime.evaluate", () => {
      throw new Error("Trusted Types said no");
    });
    await expect(ov.withOverlay(tabId, "codex", undefined, async () => "ok")).resolves.toBe("ok");
  });

  it("passes the tool's error through untouched", async () => {
    await expect(
      ov.withOverlay(tabId, "codex", undefined, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  });

  it("does nothing for tools with no tab", async () => {
    await ov.withOverlay(undefined, "codex", undefined, async () => 1);
    await new Promise((r) => setTimeout(r, 10));
    expect(evals).toHaveLength(0);
  });

  it("pings busy while a long call runs", async () => {
    await ov.withOverlay(tabId, "codex", undefined, () => new Promise((r) => setTimeout(r, ov.OVERLAY_PING_MS * 2 + 100)));
    expect(shows("busy").length).toBeGreaterThanOrEqual(2);
  });

  it("after Stop (signal aborted, debugger detached) it never reattaches to update the overlay", async () => {
    const ctrl = new AbortController();
    const attachSpy = fake.chrome.debugger.attach as unknown as { mock: { calls: unknown[] } };
    const run = ov.withOverlay(tabId, "codex", ctrl.signal, () => new Promise((r) => setTimeout(r, ov.OVERLAY_PING_MS * 2 + 100)));
    await vi.waitFor(() => expect(shows("busy").length).toBe(1));
    const attachesBefore = attachSpy.mock.calls.length;
    // stopAll: abort in-flight calls, then detach.
    ctrl.abort();
    await attach.detach(tabId);
    await run;
    await new Promise((r) => setTimeout(r, 20));
    expect(attachSpy.mock.calls.length).toBe(attachesBefore);
    expect(shows("idle")).toHaveLength(0);
  });

  it("never attaches a tab on its own", async () => {
    const other = await fake.addSproutTab("http://127.0.0.1:8787/form.html");
    await ov.withOverlay(other, "codex", undefined, async () => 1);
    await ov.hideOverlay(other);
    await new Promise((r) => setTimeout(r, 10));
    expect(fake.attached.has(other)).toBe(false);
  });

  it("hideOverlay removes it on an attached tab", async () => {
    await ov.hideOverlay(tabId);
    expect(evals.some((e) => e.includes("sprout:overlay-hide"))).toBe(true);
  });
});

describe("wait_for observer ignores the overlay", () => {
  it("skips mutations of the overlay host, like the toast", async () => {
    const { INSTALL_OBSERVER } = await import("../../src/cdp/observe");
    expect(INSTALL_OBSERVER).toContain("__sproutOverlayHost");
    expect(INSTALL_OBSERVER).toContain("__sproutOverlayGone");
  });
});

const tags = (el: FakeEl): string[] => el.children.flatMap((c) => [c.tagName, ...tags(c)]);

describe("icons on Trusted Types pages (BB-083)", () => {
  it("the cursor arrow is drawn without innerHTML", () => {
    const p = makePage();
    p.run(ov.overlayScript("busy", "codex"));
    const arrow = find(hostOf(p)!.shadow!, "arrow")!;
    expect(tags(arrow)).toEqual(["SVG", "PATH"]);
  });
  it("the wait toast logo does not use innerHTML either", async () => {
    const { TOAST_SHOW } = await import("../../src/overlay/toast");
    expect(TOAST_SHOW).not.toContain("innerHTML");
    expect(TOAST_SHOW).toContain("createElementNS");
  });
});
