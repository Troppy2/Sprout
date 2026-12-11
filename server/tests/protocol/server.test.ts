import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { testPipeEnv } from "../helpers/pipe-env.js";

let client: Client;

const env = testPipeEnv();

beforeAll(async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    env: { ...process.env, SPROUT_HOME: env.home, SPROUT_PIPE: env.pipe } as Record<string, string>,
    stderr: "ignore",
  });
  client = new Client({ name: "sprout-test", version: "0.0.0" });
  await client.connect(transport);
});

afterAll(async () => {
  await client?.close();
  rmSync(env.home, { recursive: true, force: true });
});

describe("mcp server", () => {
  it("sends instructions in the handshake", () => {
    expect(client.getInstructions()).toContain("Sprout");
  });

  it("tells agents to click through a site instead of guessing URLs (BB-075)", async () => {
    const text = client.getInstructions() ?? "";
    expect(text).toMatch(/never guess/i);
    expect(text).toMatch(/click/i);
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === "navigate")?.description).toMatch(/do not guess/i);
  });

  it("tells agents a resize makes old screenshot coordinates stale (BB-074)", () => {
    expect(client.getInstructions()).toMatch(/resiz/i);
  });

  it("lists the phase 1 tools", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);

    for (const expected of ["ping", "tabs_context", "tabs_create", "navigate", "computer"]) {
      expect(names).toContain(expected);
    }
  });

  it("lists the phase 3 reading tools", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    for (const expected of ["read_page", "get_page_text", "find"]) expect(names).toContain(expected);
    const readPage = tools.find((t) => t.name === "read_page");
    expect(readPage?.description).toMatch(/map/i);
  });

  it("ping returns a friendly error when Chrome is not running", async () => {
    const result = await client.callTool({ name: "ping", arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Chrome is not running");
  });

  it("tabs_context fails fast instead of hanging when nothing is connected", async () => {
    const result = await client.callTool({ name: "tabs_context", arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Chrome is not running");
  });
});

describe("input validation reaches the model as a clear error (SEC-031)", () => {
  it("rejects a file:// navigation", async () => {
    const result = await client.callTool({
      name: "navigate",
      arguments: { tabId: 0, url: "file:///C:/Windows/win.ini" },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Blocked URL");
  });

  it("rejects a javascript: tab", async () => {
    const result = await client.callTool({
      name: "tabs_create",
      arguments: { url: "javascript:alert(1)" },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Blocked URL");
  });

  it("lists the phase 4 tools and teaches the password rule", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    for (const expected of ["fill_credential", "wait_for"]) expect(names).toContain(expected);
    const computer = tools.find((t) => t.name === "computer");
    expect(JSON.stringify(computer?.inputSchema)).toContain("left_click");
    expect(client.getInstructions()).toMatch(/fill_credential/);
    expect(client.getInstructions()).toMatch(/wait_for/);
  });

  it("a valid click reaches the pipe (no schema refusal)", async () => {
    const result = await client.callTool({ name: "computer", arguments: { tabId: 0, action: "left_click", ref: "ref_1" } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).not.toMatch(/Input validation/i);
  });

  it("rejects a click with neither ref nor coordinate", async () => {
    const result = await client.callTool({
      name: "computer",
      arguments: { tabId: 0, action: "left_click" },
    });

    expect(result.isError).toBe(true);
  });

  it("passes a private destination on to the extension instead of refusing it (BS-C4)", async () => {
    const result = await client.callTool({ name: "navigate", arguments: { tabId: 0, url: "http://127.0.0.1:8787" } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Chrome is not running");
  });
});
