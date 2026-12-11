/**
 * Puts Sprout in ~/.sprout and registers the native host for the current user
 * (no admin). Everything is copied out of the package so that clearing the npx
 * cache does not break an installed Sprout.
 */
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SPROUT_EXTENSION_ID } from "../protocol.js";

const HOST_NAME = "com.sprout.host";

export interface InstallOptions {
  packageRoot: string;
  home: string;
  platform: NodeJS.Platform;
  /** Absolute path to node: apps started from the desktop may not have it on PATH. */
  node: string;
  run: (command: string, args: string[]) => void;
  log?: (message: string) => void;
}

export interface Installed {
  server: string;
  extension: string;
}

export function install(options: InstallOptions): Installed {
  const { packageRoot, home, platform, node, run, log = () => {} } = options;
  const sources = {
    server: path.join(packageRoot, "dist", "index.js"),
    host: path.join(packageRoot, "dist", "host.js"),
    extension: path.join(packageRoot, "extension"),
  };
  for (const file of [sources.server, sources.host, path.join(sources.extension, "manifest.json")]) {
    if (!existsSync(file)) throw new Error(`The package is missing ${file}.`);
  }

  const root = path.join(home, ".sprout");
  const app = path.join(root, "app");
  const extension = path.join(root, "extension");
  const hostDir = path.join(root, "host");
  for (const dir of [app, hostDir]) mkdirSync(dir, { recursive: true });

  const server = path.join(app, "index.js");
  const hostJs = path.join(app, "host.js");
  copyFileSync(sources.server, server);
  copyFileSync(sources.host, hostJs);
  writeFileSync(path.join(app, "package.json"), '{ "type": "module" }\n');
  cpSync(sources.extension, extension, { recursive: true, force: true });

  // Chrome runs the launcher directly.
  const windows = platform === "win32";
  const launcher = path.join(hostDir, windows ? "sprout-host.cmd" : "sprout-host.sh");
  if (windows) {
    writeFileSync(launcher, `@echo off\r\n"${node}" "${hostJs}" %*\r\n`);
  } else {
    writeFileSync(launcher, `#!/bin/sh\nexec "${node}" "${hostJs}" "$@"\n`);
    chmodSync(launcher, 0o755);
  }

  const manifest = path.join(hostDir, `${HOST_NAME}.json`);
  writeFileSync(
    manifest,
    `${JSON.stringify(
      {
        name: HOST_NAME,
        description: "Sprout native host",
        path: launcher,
        type: "stdio",
        allowed_origins: [`chrome-extension://${SPROUT_EXTENSION_ID}/`],
      },
      null,
      2,
    )}\n`,
  );
  register(options, manifest, log);
  return { server, extension };
}

function register({ platform, home, run }: InstallOptions, manifest: string, log: (m: string) => void): void {
  if (platform === "win32") {
    const browsers = [
      ["Chrome", "Google\\Chrome"],
      ["Chromium", "Chromium"],
      ["Edge", "Microsoft\\Edge"],
      ["Brave", "BraveSoftware\\Brave-Browser"],
    ];
    for (const [browser, key] of browsers) {
      try {
        run("reg", ["add", `HKCU\\Software\\${key}\\NativeMessagingHosts\\${HOST_NAME}`, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"]);
        log(`Registered the native host for ${browser}`);
      } catch {
        log(`Could not register for ${browser} (skipped)`);
      }
    }
    return;
  }
  const profiles =
    platform === "darwin"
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
  for (const [browser, relative] of profiles) {
    const profile = path.join(home, relative!);
    // Chrome always; the others only if they are installed.
    if (browser !== "Chrome" && !existsSync(profile)) continue;
    const dir = path.join(profile, "NativeMessagingHosts");
    mkdirSync(dir, { recursive: true });
    copyFileSync(manifest, path.join(dir, `${HOST_NAME}.json`));
    log(`Registered the native host for ${browser}`);
  }
}
