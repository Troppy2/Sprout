import { spawn } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { testPipeEnv } from "../helpers/pipe-env.js";

const env = testPipeEnv();

afterAll(() => rmSync(env.home, { recursive: true, force: true }));

function runUntilStdinCloses(): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["dist/index.js"], {
      cwd: path.resolve("."),
      env: { ...process.env, SPROUT_HOME: env.home, SPROUT_PIPE: env.pipe },
      stdio: ["pipe", "ignore", "pipe"],
    });

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      if (stderr.includes("ready on stdio")) child.stdin.end();
    });

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("server was still running 3s after stdin closed"));
    }, 3_000);

    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, stderr });
    });
  });
}

describe("lifecycle", () => {
  it("BB-027: exits 0 when the MCP client closes stdin", async () => {
    expect((await runUntilStdinCloses()).code).toBe(0);
  });

  it("writes nothing to SPROUT_HOME: no token, no session (only the host writes the session)", async () => {
    await runUntilStdinCloses();
    expect(existsSync(env.home) ? readdirSync(env.home) : []).toEqual([]);
  });
});
