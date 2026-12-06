// Phase 2, steps 2.2 + 2.4. Real sockets on a unique SPROUT_PIPE per test.
import net from "node:net";
import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeLine, LineReader } from "../../src/host/lines.js";
import { startPipeServer, type PipeConnection } from "../../src/host/pipe-server.js";
import { newNonce, newSecret, proofFor, verifyProof, writeSessionSecret } from "../../src/host/session.js";
import { sessionFilePath } from "../../src/paths.js";
import { PROTOCOL_VERSION, type HelloFrame } from "../../src/protocol.js";
import {
  callExtension,
  HOST_UNAVAILABLE_MESSAGE,
  resetPipeForTests,
  setCallTimeoutForTests,
} from "../../src/pipe.js";
import { testPipeEnv } from "../helpers/pipe-env.js";

let env: { home: string; pipe: string };
const servers: net.Server[] = [];

beforeEach(() => {
  env = testPipeEnv();
  process.env.SPROUT_HOME = env.home;
  process.env.SPROUT_PIPE = env.pipe;
  resetPipeForTests();
  setCallTimeoutForTests(45_000);
});

afterEach(async () => {
  resetPipeForTests();
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(() => r(undefined)))));
  delete process.env.SPROUT_HOME;
  delete process.env.SPROUT_PIPE;
  rmSync(env.home, { recursive: true, force: true });
});

/** Opens a raw socket and returns a line-level driver. */
function rawClient(): Promise<{ socket: net.Socket; next: () => Promise<Record<string, unknown> | "closed"> }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(env.pipe);
    const reader = new LineReader();
    const queue: Array<Record<string, unknown> | "closed"> = [];
    const waiters: Array<(v: Record<string, unknown> | "closed") => void> = [];
    const push = (v: Record<string, unknown> | "closed") => {
      const w = waiters.shift();
      if (w) w(v);
      else queue.push(v);
    };
    socket.on("data", (c) => reader.push(c).forEach((f) => push(f as Record<string, unknown>)));
    socket.on("close", () => push("closed"));
    socket.on("error", () => {});
    socket.once("connect", () =>
      resolve({
        socket,
        next: () => (queue.length ? Promise.resolve(queue.shift()!) : new Promise((r) => waiters.push(r))),
      }),
    );
    socket.once("error", reject);
  });
}

async function host(secret: string, onClient: (c: PipeConnection, h: HelloFrame) => void, helloTimeoutMs?: number) {
  const server = await startPipeServer({ pipePath: env.pipe, secret, onClient, helloTimeoutMs });
  servers.push(server);
  return server;
}

function hello(): HelloFrame {
  return { type: "hello", protocol: PROTOCOL_VERSION, client: "test", clientVersion: "1", serverVersion: "1", pid: 1 };
}

describe("pipe handshake", () => {
  it("a server holding the secret completes the handshake and gets welcome", async () => {
    const secret = newSecret();
    let joined: HelloFrame | undefined;
    await host(secret, (c, h) => {
      joined = h;
      c.send({ type: "welcome", clientId: 1 });
    });

    const { socket, next } = await rawClient();
    const challenge = await next();
    expect(challenge).toMatchObject({ type: "challenge" });
    const myNonce = newNonce();
    socket.write(encodeLine({ type: "proof", proof: proofFor(secret, (challenge as { nonce: string }).nonce), nonce: myNonce }));
    const hostProof = (await next()) as { type: string; proof: string };
    expect(hostProof.type).toBe("host-proof");
    expect(verifyProof(secret, myNonce, hostProof.proof)).toBe(true);
    socket.write(encodeLine(hello()));
    expect(await next()).toEqual({ type: "welcome", clientId: 1 });
    expect(joined?.client).toBe("test");
    socket.destroy();
  });

  it("a wrong proof is disconnected", async () => {
    await host(newSecret(), () => {});
    const { socket, next } = await rawClient();
    const challenge = (await next()) as { nonce: string };
    socket.write(encodeLine({ type: "proof", proof: proofFor(newSecret(), challenge.nonce), nonce: newNonce() }));
    expect(await next()).toBe("closed");
  });

  it("no hello within the timeout is disconnected", async () => {
    await host(newSecret(), () => {}, 100);
    const { next } = await rawClient();
    await next(); // challenge
    expect(await next()).toBe("closed");
  });

  it("a fake host with the wrong secret is refused by the server (mutual)", async () => {
    writeSessionSecret(newSecret(), sessionFilePath());
    // The fake host does not know the secret: it answers with a made-up proof.
    const fake = net.createServer((socket) => {
      const reader = new LineReader();
      socket.on("error", () => {});
      socket.write(encodeLine({ type: "challenge", nonce: newNonce() }));
      socket.on("data", (c) => {
        for (const f of reader.push(c) as Array<{ type: string }>) {
          if (f.type === "proof") socket.write(encodeLine({ type: "host-proof", proof: "0".repeat(64) }));
          if (f.type === "hello") throw new Error("the server sent hello to a fake host");
        }
      });
    });
    await new Promise<void>((r) => fake.listen(env.pipe, () => r()));
    servers.push(fake);

    await expect(callExtension({ tool: "ping" })).rejects.toMatchObject({ code: "handshake_failed" });
  });
});

/** A real pipe server answering tool frames with `answer`. */
async function fakeExtensionHost(answer: (frame: Record<string, unknown>, conn: PipeConnection) => void) {
  const secret = writeSessionSecret(newSecret(), sessionFilePath());
  let connects = 0;
  await host(secret, (conn) => {
    connects++;
    conn.onFrame = (f) => answer(f as Record<string, unknown>, conn);
    conn.send({ type: "welcome", clientId: connects });
  });
  return { connects: () => connects };
}

describe("callExtension", () => {
  it("with no session file rejects host_unavailable with the plain message", async () => {
    await expect(callExtension({ tool: "ping" })).rejects.toMatchObject({
      code: "host_unavailable",
      message: HOST_UNAVAILABLE_MESSAGE,
    });
  });

  it("connects lazily on the first call and reuses the connection", async () => {
    const h = await fakeExtensionHost((f, c) => c.send({ type: "reply", requestId: f.requestId, data: "pong" }));
    expect(h.connects()).toBe(0);
    expect(await callExtension({ tool: "ping" })).toBe("pong");
    expect(await callExtension({ tool: "ping" })).toBe("pong");
    expect(h.connects()).toBe(1);
  });

  it("concurrent first calls share one connect", async () => {
    const h = await fakeExtensionHost((f, c) => c.send({ type: "reply", requestId: f.requestId, data: f.requestId }));
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => callExtension({ tool: "ping" })));
    expect(new Set(results).size).toBe(5);
    expect(h.connects()).toBe(1);
  });

  it("an error reply rejects with extension_error and the extension's text", async () => {
    await fakeExtensionHost((f, c) => c.send({ type: "reply", requestId: f.requestId, error: "Unknown tool: x" }));
    await expect(callExtension({ tool: "x" })).rejects.toMatchObject({ code: "extension_error", message: "Unknown tool: x" });
  });

  it("times out with extension_timeout", async () => {
    setCallTimeoutForTests(100);
    await fakeExtensionHost(() => {});
    await expect(callExtension({ tool: "ping" })).rejects.toMatchObject({ code: "extension_timeout" });
  });

  it("refuses past 64 calls in flight", async () => {
    await fakeExtensionHost(() => {});
    setCallTimeoutForTests(2_000);
    const calls = Array.from({ length: 64 }, () => callExtension({ tool: "ping" }).catch(() => undefined));
    await expect(callExtension({ tool: "ping" })).rejects.toMatchObject({ code: "too_many_requests" });
    resetPipeForTests();
    await Promise.all(calls);
  });
});
