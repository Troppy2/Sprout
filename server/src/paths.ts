/**
 * Where the host and the servers meet. Node only (the extension never imports this).
 * Plumbing written by Claude (phase 2.0).
 *
 * `SPROUT_HOME` exists so tests never touch the real ~/.sprout.
 */
import os from "node:os";
import path from "node:path";

export function sproutHome(): string {
  const override = process.env.SPROUT_HOME?.trim();
  return override ? path.resolve(override) : path.join(os.homedir(), ".sprout");
}

/** The per-session secret the host writes and every server reads. */
export function sessionFilePath(): string {
  return path.join(sproutHome(), "session");
}

/**
 * Windows: a named pipe, one per OS user. Elsewhere: a Unix socket inside a
 * 0700 folder. `SPROUT_PIPE` overrides both (tests use a unique name per run).
 */
export function pipePath(): string {
  const override = process.env.SPROUT_PIPE?.trim();
  if (override) return override;

  if (process.platform === "win32") {
    const user = (os.userInfo().username || "user").replace(/[^A-Za-z0-9_.-]/g, "_");
    return `\\\\.\\pipe\\sprout-${user}`;
  }
  return path.join(sproutHome(), "run", "sprout.sock");
}
