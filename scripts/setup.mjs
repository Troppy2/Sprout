// One-command local setup for Sprout (Windows, macOS, Linux).
// Usage: node scripts/setup.mjs [--codex] [--no-open]
//
// Does: builds the extension and server, registers the native host for this
// user, writes the MCP entry into the Codex config (with a one-time backup),
// and opens chrome://extensions with the dist folder ready to load. Chrome does not allow loading an unpacked extension
// from a script, so the final "Load unpacked" click stays manual.
//
// Does NOT: commit, push, or touch git. There is no token: the host writes a
// per-session secret that only the servers read.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, copyFileSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));

// --- `node scripts/setup.mjs register-host` (phase 2.0) ----------------------
// Registers the native host for the current user only (no admin), for every
// Chromium browser found. Writes only under ~/.sprout/host and the per-browser
// NativeMessagingHosts entry. Spec: .claude/plans/specs/04-installer-client-presets.md
if (process.argv[2] === "register-host") {
  registerHost();
  process.exit(0);
}

function registerHost() {
  const HOST_NAME = "com.sprout.host";
  const EXTENSION_ID = "njkdmnnddihonlemhncieneengnaijop"; // manifest `key`; server/src/protocol.ts SPROUT_EXTENSION_ID
  const hostJs = path.join(root, "server", "dist", "host.js");
  if (!existsSync(hostJs)) {
    console.error(`Missing ${hostJs}. Run npm run build in server/ first.`);
    process.exit(1);
  }

  const hostDir = path.join(os.homedir(), ".sprout", "host");
  mkdirSync(hostDir, { recursive: true });

  // Chrome runs the launcher directly, so it must name node by absolute path
  // (GUI-started Chrome may not have node on PATH).
  const launcher = path.join(hostDir, process.platform === "win32" ? "sprout-host.cmd" : "sprout-host.sh");
  if (process.platform === "win32") {
    writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${hostJs}" %*\r\n`);
  } else {
    writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${hostJs}" "$@"\n`, { mode: 0o755 });
    chmodSync(launcher, 0o755);
  }

  const manifestPath = path.join(hostDir, `${HOST_NAME}.json`);
  const manifest = {
    name: HOST_NAME,
    description: "Sprout native host",
    path: launcher,
    type: "stdio",
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Wrote ${launcher}\nWrote ${manifestPath}`);

  const home = os.homedir();
  if (process.platform === "win32") {
    const keys = [
      ["Chrome", "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts"],
      ["Chromium", "HKCU\\Software\\Chromium\\NativeMessagingHosts"],
      ["Edge", "HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts"],
      ["Brave", "HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts"],
    ];
    for (const [browser, base] of keys) {
      try {
        execFileSync("reg", ["add", `${base}\\${HOST_NAME}`, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"], { stdio: "ignore" });
        console.log(`Registered for ${browser}`);
      } catch {
        console.log(`Could not register for ${browser} (skipped)`);
      }
    }
  } else {
    const dirs =
      process.platform === "darwin"
        ? [
            ["Chrome", "Library/Application Support/Google/Chrome"],
            ["Chromium", "Library/Application Support/Chromium"],
            ["Edge", "Library/Application Support/Microsoft Edge"],
            ["Brave", "Library/Application Support/BraveSoftware/Brave-Browser"],
          ]
        : [
            ["Chrome", ".config/google-chrome"],
            ["Chromium", ".config/chromium"],
            ["Edge", ".config/microsoft-edge"],
            ["Brave", ".config/BraveSoftware/Brave-Browser"],
          ];
    for (const [browser, rel] of dirs) {
      const profileDir = path.join(home, rel);
      if (browser !== "Chrome" && !existsSync(profileDir)) continue;
      const target = path.join(profileDir, "NativeMessagingHosts");
      mkdirSync(target, { recursive: true });
      copyFileSync(manifestPath, path.join(target, `${HOST_NAME}.json`));
      console.log(`Registered for ${browser}`);
    }
  }
  console.log("Done. No browser restart needed; the extension connects on its next attempt.");
}
const isWindows = process.platform === "win32";
const npm = isWindows ? "npm.cmd" : "npm";

function run(cwd, cmd, argv) {
  execFileSync(cmd, argv, { cwd, stdio: "inherit", shell: isWindows });
}

function step(msg) {
  console.log(`\n==> ${msg}`);
}

// 1. Build both packages so dist/ is current.
step("Installing and building the extension");
const extDir = path.join(root, "extension");
if (!existsSync(path.join(extDir, "node_modules"))) run(extDir, npm, ["install"]);
run(extDir, npm, ["run", "build"]);

step("Installing and building the server");
const serverDir = path.join(root, "server");
if (!existsSync(path.join(serverDir, "node_modules"))) run(serverDir, npm, ["install"]);
run(serverDir, npm, ["run", "build"]);

// 2. Native host. Chrome starts it; this only registers where it lives.
step("Registering the Sprout native host");
registerHost();

// 3. Codex MCP entry. Idempotent: replaces any existing [mcp_servers.sprout] block.
if (args.has("--codex") || !args.has("--no-codex")) {
  step("Wiring Sprout into Codex");
  const codexConfig = path.join(os.homedir(), ".codex", "config.toml");
  const serverEntry = path.join(serverDir, "dist", "index.js");
  const block = [
    "[mcp_servers.sprout]",
    'command = "node"',
    `args = ['${serverEntry}']`,
    "",
  ].join("\n");

  if (!existsSync(path.dirname(codexConfig))) {
    console.log(`Codex is not set up (no ${path.dirname(codexConfig)}). Skipping.`);
  } else {
    const current = existsSync(codexConfig) ? readFileSync(codexConfig, "utf8") : "";
    const backup = `${codexConfig}.bak-sprout`;
    if (current && !existsSync(backup)) copyFileSync(codexConfig, backup);

    // Drop the old sprout block (header up to the next table header), then append the new one.
    const stripped = current.replace(/^\[mcp_servers\.sprout\][\s\S]*?(?=^\[|(?![\s\S]))/m, "").replace(/\n{3,}/g, "\n\n");
    writeFileSync(codexConfig, `${stripped.trimEnd()}\n\n${block}`);
    console.log(`Updated ${codexConfig} (backup: ${backup})`);
  }
}

// 4. Clipboard + open Chrome page and the dist folder.
if (!args.has("--no-open")) {
  step("Preparing the extension install");
  const dist = path.join(extDir, "dist");
  if (isWindows) {
    spawn("cmd", ["/c", "start", "", "chrome", "chrome://extensions"], { detached: true, stdio: "ignore" }).unref();
    spawn("explorer", [dist], { detached: true, stdio: "ignore" }).unref();
  } else if (process.platform === "darwin") {
    spawn("open", ["-a", "Google Chrome", "chrome://extensions"], { detached: true, stdio: "ignore" }).unref();
    spawn("open", [dist], { detached: true, stdio: "ignore" }).unref();
  } else {
    spawn("xdg-open", [dist], { detached: true, stdio: "ignore" }).unref();
  }
}

console.log(`
Last steps (manual, Chrome blocks scripted loading):
  1. chrome://extensions -> Developer mode on -> Load unpacked -> select extension/dist
  2. Restart Codex, run /mcp, confirm sprout is listed and connected
`);
