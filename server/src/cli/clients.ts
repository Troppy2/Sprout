/**
 * The MCP clients `sprout-browser setup` can configure: where each keeps its
 * config, and how to add Sprout to it without touching anything else.
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

export type ClientId = "claude-code" | "claude-desktop" | "codex" | "cursor" | "opencode" | "vscode";

export interface Client {
  id: ClientId;
  name: string;
  file: string;
}

export interface ServerEntry {
  command: string;
  args: string[];
}

export interface Where {
  platform: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
}

/** Where apps keep per-user data: %APPDATA%, Application Support or ~/.config. */
function appData({ platform, home, env }: Where): string {
  if (platform === "win32") return env.APPDATA ?? path.join(home, "AppData", "Roaming");
  if (platform === "darwin") return path.join(home, "Library", "Application Support");
  return path.join(home, ".config");
}

function claudeDesktopFiles(where: Where): string[] {
  const dirs = [path.join(appData(where), "Claude")];
  const local = where.env.LOCALAPPDATA;
  if (where.platform === "win32" && local) {
    // The Windows Store build keeps its config here instead.
    const base = path.join(local, "Claude-Data");
    if (existsSync(base)) {
      for (const name of readdirSync(base)) {
        if (name.startsWith("claude_")) dirs.push(path.join(base, name));
      }
    }
  }
  return dirs.filter(existsSync).map((dir) => path.join(dir, "claude_desktop_config.json"));
}

/** The clients installed on this machine, judged by their config folder. */
export function detectClients(where: Where): Client[] {
  const found: Client[] = [];
  const add = (id: ClientId, name: string, file: string, marker: string) => {
    if (existsSync(marker)) found.push({ id, name, file });
  };
  const { home } = where;

  add("claude-code", "Claude Code", path.join(home, ".claude.json"), path.join(home, ".claude"));
  for (const file of claudeDesktopFiles(where)) found.push({ id: "claude-desktop", name: "Claude Desktop", file });
  add("codex", "Codex", path.join(home, ".codex", "config.toml"), path.join(home, ".codex"));
  add("cursor", "Cursor", path.join(home, ".cursor", "mcp.json"), path.join(home, ".cursor"));

  const openCode = path.join(home, ".config", "opencode");
  const jsonc = path.join(openCode, "opencode.jsonc");
  add("opencode", "OpenCode", existsSync(jsonc) ? jsonc : path.join(openCode, "opencode.json"), openCode);

  const code = path.join(appData(where), "Code", "User");
  add("vscode", "VS Code", path.join(code, "mcp.json"), code);
  return found;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** The object at `key`, created if missing. Null when something else is there. */
function child(parent: Json, key: string): Json | null {
  parent[key] ??= {};
  const value = parent[key];
  return isObject(value) ? value : null;
}

function codexConfig(text: string, entry: ServerEntry): string {
  const block = [
    "[mcp_servers.sprout]",
    `command = ${JSON.stringify(entry.command)}`,
    `args = [${entry.args.map((a) => JSON.stringify(a)).join(", ")}]`,
  ].join("\n");
  // From our header up to the next table header, or the end of the file.
  const rest = text
    .replace(/^\[mcp_servers\.sprout\][\s\S]*?(?=^\[|(?![\s\S]))/m, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return `${rest ? `${rest}\n\n` : ""}${block}\n`;
}

/**
 * The new config text with Sprout in it, or null when the file is not something
 * we can safely rewrite (comments, or an unexpected shape).
 */
export function applyEntry(id: ClientId, text: string, entry: ServerEntry): string | null {
  const body = text.replace(/^﻿/, "");
  if (id === "codex") return codexConfig(body, entry);

  let root: unknown;
  try {
    root = body.trim() ? JSON.parse(body) : {};
  } catch {
    return null;
  }
  if (!isObject(root)) return null;

  if (id === "opencode") {
    const mcp = child(root, "mcp");
    if (!mcp) return null;
    // OpenCode 2 nests under mcp.servers, 1.x puts servers directly under mcp.
    const flat = !("servers" in mcp) && Object.keys(mcp).length > 0;
    const servers = flat ? mcp : child(mcp, "servers");
    if (!servers) return null;
    servers.sprout = { type: "local", command: [entry.command, ...entry.args] };
  } else {
    const servers = child(root, id === "vscode" ? "servers" : "mcpServers");
    if (!servers) return null;
    const typed = id === "vscode" || id === "claude-code";
    servers.sprout = typed ? { type: "stdio", ...entry } : { ...entry };
  }
  return `${JSON.stringify(root, null, 2)}\n`;
}
