import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { install } from "../../src/cli/install.js";
import { SPROUT_EXTENSION_ID } from "../../src/protocol.js";

function fakePackage() {
  const root = mkdtempSync(path.join(os.tmpdir(), "sprout-pkg-"));
  mkdirSync(path.join(root, "dist"));
  mkdirSync(path.join(root, "extension"));
  writeFileSync(path.join(root, "dist", "index.js"), "server");
  writeFileSync(path.join(root, "dist", "host.js"), "host");
  writeFileSync(path.join(root, "extension", "manifest.json"), "{}");
  return root;
}
const home = () => mkdtempSync(path.join(os.tmpdir(), "sprout-home-"));

describe("install", () => {
  it("copies the server, host and extension out of the package cache", () => {
    const h = home();
    const out = install({ packageRoot: fakePackage(), home: h, platform: "linux", node: "/usr/bin/node", run: () => {} });
    expect(readFileSync(out.server, "utf8")).toBe("server");
    expect(readFileSync(path.join(h, ".sprout", "app", "host.js"), "utf8")).toBe("host");
    expect(JSON.parse(readFileSync(path.join(h, ".sprout", "app", "package.json"), "utf8")).type).toBe("module");
    expect(existsSync(path.join(out.extension, "manifest.json"))).toBe(true);
  });

  it("registers a host that accepts only the Sprout extension", () => {
    const h = home();
    install({ packageRoot: fakePackage(), home: h, platform: "linux", node: "/usr/bin/node", run: () => {} });
    const file = path.join(h, ".config", "google-chrome", "NativeMessagingHosts", "com.sprout.host.json");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    expect(manifest.allowed_origins).toEqual([`chrome-extension://${SPROUT_EXTENSION_ID}/`]);
    expect(readFileSync(manifest.path, "utf8")).toContain(path.join(h, ".sprout", "app", "host.js"));
  });

  it("registers in the Windows registry through the runner", () => {
    const calls: string[][] = [];
    install({ packageRoot: fakePackage(), home: home(), platform: "win32", node: "C:\\node.exe", run: (cmd, args) => calls.push([cmd, ...args]) });
    expect(calls.map((c) => c[0])).toEqual(["reg", "reg", "reg", "reg"]);
    expect(calls[0]![2]).toBe("HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.sprout.host");
  });

  it("stops with a clear message when the package has no extension", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "sprout-empty-"));
    expect(() => install({ packageRoot: root, home: home(), platform: "linux", node: "n", run: () => {} })).toThrow(/missing/i);
  });
});
