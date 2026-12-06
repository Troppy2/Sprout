// Phase 2, step 2.5 (GitHub #10). The server process must survive everything except stdin closing.
// Layer 2 style: spawn the built `dist/index.js` with a private SPROUT_HOME and SPROUT_PIPE.
// Requires `npm run build` first.
import type net from "node:net";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startPipeServer, type PipeConnection } from "../../src/host/pipe-server.js";
import { newSecret, writeSessionSecret } from "../../src/host/session.js";
import { testPipeEnv } from "../helpers/pipe-env.js";
import path from "node:path";

let env: { home: string; pipe: string };
let client: Client;
let transport: StdioClientTransport;
let stderr = "";

/** A stand-in for the native host + extension: answers every tool with `answer`. */
interface FakeHost {
  server: net.Server;
  connections: PipeConnection[];
  kill: () => Promise<void>;
}

async function startFakeHost(answer: (f: Record<string, unknown>, c: PipeConnection) => void): Promise<FakeHost> {
  const secret = writeSessionSecret(newSecret(), path.join(env.home, "session"));
  const connections: PipeConnection[] = [];
  const server = await startPipeServer({
    pipePath: env.pipe,
    secret,
    onClient: (conn) => {
      connections.push(conn);
      conn.onFrame = (f) => answer(f as Record<string, unknown>, conn);
      conn.send({ type: "welcome", clientId: connections.length });
    },
  });
  return {
    server,
    connections,
    kill: () =>
      new Promise((resolve) => {
        for (const c of connections) c.socket.destroy();
        server.close(() => resolve());
      }),
  };
}

const pong = (f: Record<string, unknown>, c: PipeConnection) => c.send({ type: "reply", requestId: f.requestId, data: "pong" });

function text(result: Awaited<ReturnType<Client["callTool"]>>): string {
  return JSON.stringify(result.content);
}

beforeEach(async () => {
  env = testPipeEnv();
  stderr = "";
  transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    env: { ...process.env, SPROUT_HOME: env.home, SPROUT_PIPE: env.pipe, SPROUT_TEST_HOOKS: "1" } as Record<string, string>,
    stderr: "pipe",
  });
  transport.stderr?.on("data", (chunk) => (stderr += chunk.toString()));
  client = new Client({ name: "resilience-test", version: "0.0.0" });
  await client.connect(transport);
});

afterEach(async () => {
  await client?.close();
  rmSync(env.home, { recursive: true, force: true });
});

describe("server stays up", () => {
  it("a tool handler that throws returns a tool error; the next call works", async () => {
    const host = await startFakeHost(pong);
    const thrown = await client.callTool({ name: "__test_throw", arguments: {} });
    expect(thrown.isError).toBe(true);
    const next = await client.callTool({ name: "ping", arguments: {} });
    expect(next.isError).toBeFalsy();
    expect(text(next)).toContain("pong");
    await host.kill();
  });

  it("an unhandled promise rejection is logged and the process keeps running", async () => {
    await client.callTool({ name: "__test_throw", arguments: {} });
    await new Promise((r) => setTimeout(r, 100));
    expect(stderr).toContain("unhandled rejection");
    const tools = await client.listTools();
    expect(tools.tools.length).toBeGreaterThan(0);
  });

  it("killing the host mid-call gives connection_lost; the next call reconnects", async () => {
    let host = await startFakeHost(() => {}); // never answers
    const stuck = client.callTool({ name: "ping", arguments: {} });
    await new Promise((r) => setTimeout(r, 200));
    await host.kill();
    const lost = await stuck;
    expect(lost.isError).toBe(true);
    expect(text(lost)).toContain("connection_lost");

    host = await startFakeHost(pong);
    const next = await client.callTool({ name: "ping", arguments: {} });
    expect(text(next)).toContain("pong");
    await host.kill();
  });

  it("no host at all: every call returns host_unavailable, process alive after 10 calls", async () => {
    for (let i = 0; i < 10; i++) {
      const result = await client.callTool({ name: "ping", arguments: {} });
      expect(result.isError).toBe(true);
      expect(text(result)).toContain("Chrome is not running");
    }
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
  });

  it("closing stdin still exits (BB-027)", async () => {
    const pid = transport.pid;
    expect(pid).toBeTypeOf("number");
    await client.close();
    await new Promise((r) => setTimeout(r, 500));
    expect(() => process.kill(pid!, 0)).toThrow();
  });
});
