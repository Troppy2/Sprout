// Phase 4, step 4.7. Stop halts first, rejects every in-flight call, detaches, tells the popup.
import { beforeEach, describe, expect, it } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { freshChrome } from "../helpers/setup";

let fake: FakeChrome;
let stop: typeof import("../../src/stop");
let inflight: typeof import("../../src/inflight");
let halt: typeof import("../../src/policy/halt");

beforeEach(async () => {
  fake = freshChrome();
  stop = await import("../../src/stop");
  inflight = await import("../../src/inflight");
  halt = await import("../../src/policy/halt");
});

const never = () => new Promise<never>(() => {});

describe("in-flight calls", () => {
  it("a tracked call resolves normally and is forgotten", async () => {
    expect(await inflight.runTracked(1, 1, async () => "ok")).toBe("ok");
    expect(inflight.inFlightCount()).toBe(0);
  });

  it("two agents may share a requestId", async () => {
    const a = inflight.runTracked(1, 7, never);
    const b = inflight.runTracked(2, 7, never);
    expect(inflight.inFlightCount()).toBe(2);
    inflight.abortAll("x");
    await expect(a).rejects.toThrow("x");
    await expect(b).rejects.toThrow("x");
  });

  it("the handler sees an aborted signal", async () => {
    let seen: AbortSignal | undefined;
    const p = inflight.runTracked(1, 2, (signal) => ((seen = signal), never()));
    inflight.abortAll("stop");
    await p.catch(() => {});
    expect(seen?.aborted).toBe(true);
  });
});

describe("stopAll", () => {
  it("halts, rejects in-flight calls with the paused message, detaches, notifies", async () => {
    const tabId = await fake.addSproutTab("https://example.com/");
    const attach = await import("../../src/cdp/attach");
    await attach.ensureAttached(tabId);
    const call = inflight.runTracked(4, 1, never);
    const started = Date.now();
    await stop.stopAll("Stop button");
    await expect(call).rejects.toThrow(halt.HALTED_MESSAGE);
    expect(Date.now() - started).toBeLessThan(300);
    expect((await halt.readHalt()).reason).toBe("Stopped by the user (Stop button)");
    expect(fake.attached.size).toBe(0);
    expect(fake.chrome.runtime.sendMessage).toHaveBeenCalledWith({ type: "sprout-stopped" });
  });

  it("sets the halt before anything else can fail", async () => {
    fake.chrome.debugger.getTargets.mockRejectedValueOnce(new Error("boom"));
    fake.chrome.runtime.sendMessage.mockRejectedValueOnce(new Error("no receiver"));
    await stop.stopAll("x");
    expect((await halt.readHalt()).halted).toBe(true);
  });

  it("Alt+Shift+S (the sprout-stop command) stops", async () => {
    fake.chrome.commands.onCommand.emit("sprout-stop");
    await new Promise((r) => setTimeout(r, 5));
    expect((await halt.readHalt()).halted).toBe(true);
  });

  it("other commands do nothing", async () => {
    fake.chrome.commands.onCommand.emit("something-else");
    await new Promise((r) => setTimeout(r, 5));
    expect((await halt.readHalt()).halted).toBe(false);
  });
});
