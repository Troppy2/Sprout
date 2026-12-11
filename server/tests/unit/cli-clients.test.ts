import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyEntry, detectClients } from "../../src/cli/clients.js";

const entry = { command: "C:\\Program Files\\node.exe", args: ["C:\\Users\\a\\.sprout\\app\\index.js"] };
const home = () => mkdtempSync(path.join(os.tmpdir(), "sprout-cli-"));
const json = (text: string | null) => JSON.parse(text!);

describe("detectClients", () => {
  it("finds nothing in an empty home", () => {
    expect(detectClients({ platform: "linux", home: home(), env: {} })).toEqual([]);
  });

  it("finds the clients whose folders exist", () => {
    const h = home();
    for (const dir of [".claude", ".codex", ".cursor", ".config/opencode", ".config/Code/User"]) {
      mkdirSync(path.join(h, dir), { recursive: true });
    }
    const found = detectClients({ platform: "linux", home: h, env: {} }).map((c) => c.id);
    expect(found).toEqual(["claude-code", "codex", "cursor", "opencode", "vscode"]);
  });

  it("finds the Windows Store build of Claude Desktop", () => {
    const h = home();
    const local = path.join(h, "AppData", "Local");
    mkdirSync(path.join(local, "Claude-Data", "claude_abc"), { recursive: true });
    const found = detectClients({ platform: "win32", home: h, env: { LOCALAPPDATA: local } });
    expect(found.map((c) => c.file)).toEqual([path.join(local, "Claude-Data", "claude_abc", "claude_desktop_config.json")]);
  });

  it("prefers an existing opencode.jsonc", () => {
    const h = home();
    const dir = path.join(h, ".config", "opencode");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "opencode.jsonc"), "{}");
    expect(detectClients({ platform: "linux", home: h, env: {} })[0]!.file).toBe(path.join(dir, "opencode.jsonc"));
  });
});

describe("applyEntry", () => {
  it("adds sprout and keeps everything else", () => {
    const out = json(applyEntry("cursor", '{"mcpServers":{"other":{"command":"x"}},"keep":1}', entry));
    expect(out.mcpServers.other).toEqual({ command: "x" });
    expect(out.mcpServers.sprout).toEqual(entry);
    expect(out.keep).toBe(1);
  });

  it("starts from an empty or missing file, with a BOM", () => {
    expect(json(applyEntry("claude-desktop", "", entry)).mcpServers.sprout).toEqual(entry);
    expect(json(applyEntry("claude-code", "\uFEFF{}", entry)).mcpServers.sprout).toEqual({ type: "stdio", ...entry });
  });

  it("uses servers for VS Code", () => {
    expect(json(applyEntry("vscode", "{}", entry)).servers.sprout).toEqual({ type: "stdio", ...entry });
  });

  it("follows the OpenCode layout already in the file", () => {
    const local = { type: "local", command: [entry.command, ...entry.args] };
    expect(json(applyEntry("opencode", '{"mcp":{"servers":{"a":{}}}}', entry)).mcp.servers.sprout).toEqual(local);
    expect(json(applyEntry("opencode", '{"mcp":{"a":{"type":"local"}}}', entry)).mcp.sprout).toEqual(local);
    expect(json(applyEntry("opencode", "{}", entry)).mcp.servers.sprout).toEqual(local);
  });

  it("refuses a file it cannot parse instead of rewriting it", () => {
    expect(applyEntry("cursor", "{ // comment\n}", entry)).toBeNull();
    expect(applyEntry("cursor", "[]", entry)).toBeNull();
    expect(applyEntry("cursor", '{"mcpServers":"nope"}', entry)).toBeNull();
  });

  it("replaces the Codex block and leaves the other tables", () => {
    const before = '[model]\nname = "m"\n\n[mcp_servers.sprout]\ncommand = "old"\nargs = []\n\n[mcp_servers.other]\ncommand = "o"\n';
    const out = applyEntry("codex", before, entry)!;
    expect(out).not.toContain('"old"');
    expect(out).toContain('[mcp_servers.other]\ncommand = "o"');
    expect(out).toContain(`args = [${JSON.stringify(entry.args[0])}]`);
    expect(out.match(/\[mcp_servers\.sprout\]/g)).toHaveLength(1);
    expect(applyEntry("codex", out, entry)).toBe(out);
  });
});
