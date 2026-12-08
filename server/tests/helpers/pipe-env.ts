import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export function testPipeEnv(): { home: string; pipe: string } {
  const home = mkdtempSync(path.join(tmpdir(), "sprout-"));
  const id = randomBytes(6).toString("hex");
  const pipe = process.platform === "win32" ? `\\\\.\\pipe\\sprout-test-${id}` : path.join(home, "run", "s.sock");
  return { home, pipe };
}
