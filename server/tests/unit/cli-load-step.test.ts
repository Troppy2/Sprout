import { describe, expect, it } from "vitest";
import { prepareLoadStep } from "../../src/cli/load-step.js";

type Call = { command: string; args: string[]; input?: string };

function recorder(fail: string[] = []) {
  const calls: Call[] = [];
  const run = (command: string, args: string[], input?: string) => {
    if (fail.includes(command)) throw new Error("not found");
    calls.push({ command, args, input });
  };
  return { calls, run };
}

describe("prepareLoadStep", () => {
  it("copies the folder path and opens the extensions page on Windows", () => {
    const { calls, run } = recorder();
    const done = prepareLoadStep({ platform: "win32", extension: "C:\\Users\\a b\\.sprout\\extension", run });
    expect(done).toEqual({ copied: true, opened: true });
    expect(calls[0]).toEqual({ command: "clip", args: [], input: "C:\\Users\\a b\\.sprout\\extension" });
    expect(calls[1]).toEqual({ command: "cmd", args: ["/c", "start", "", "chrome", "chrome://extensions"], input: undefined });
  });

  it("uses pbcopy and open on macOS", () => {
    const { calls, run } = recorder();
    prepareLoadStep({ platform: "darwin", extension: "/Users/a/.sprout/extension", run });
    expect(calls.map((c) => c.command)).toEqual(["pbcopy", "open"]);
    expect(calls[1]!.args).toEqual(["-a", "Google Chrome", "chrome://extensions"]);
  });

  it("falls back to xclip on Linux and does not start a browser", () => {
    const { calls, run } = recorder(["wl-copy"]);
    const done = prepareLoadStep({ platform: "linux", extension: "/home/a/.sprout/extension", run });
    expect(done).toEqual({ copied: true, opened: false });
    expect(calls).toEqual([{ command: "xclip", args: ["-selection", "clipboard"], input: "/home/a/.sprout/extension" }]);
  });

  it("reports what failed instead of throwing", () => {
    const { run } = recorder(["clip", "cmd"]);
    expect(prepareLoadStep({ platform: "win32", extension: "x", run })).toEqual({ copied: false, opened: false });
  });
});
