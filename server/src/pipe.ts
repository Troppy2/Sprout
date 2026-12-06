/**
 * The MCP server's side of the pipe. Replaces bridge.ts at step 2.7, keeping
 * the same `callExtension(request)` shape so no tool registration changes.
 */

import { createConnection, type Socket } from "node:net";
import { LineReader, encodeLine } from "./host/lines.js";
import { newNonce, proofFor, readSessionSecret, verifyProof } from "./host/session.js";
import { pipePath } from "./paths.js";
import { PROTOCOL_VERSION } from "./protocol.js";

export interface ToolRequest {
  tool: string;
  args?: Record<string, unknown>;
}

export interface ClientIdentity {
  client: string;
  clientVersion: string;
}

export type PipeErrorCode =
  | "host_unavailable"
  | "handshake_failed"
  | "protocol_mismatch"
  | "extension_timeout"
  | "extension_error"
  | "connection_lost"
  | "too_many_requests";

export class PipeError extends Error {
  constructor(
    readonly code: PipeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PipeError";
  }
}

export const HOST_UNAVAILABLE_MESSAGE =
  "Chrome is not running, or the Sprout extension is off. Open Chrome with Sprout enabled, then try again.";

const CONNECTION_LOST_MESSAGE = "The connection to Sprout dropped. Try the call again.";

const SERVER_VERSION = "0.1.0";

let callTimeoutMs = 45_000;
const HANDSHAKE_TIMEOUT_MS = 5_000;
const MAX_IN_FLIGHT = 64;
const BACKOFF_START_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: PipeError) => void;
  timer: NodeJS.Timeout;
}

type Frame = Record<string, unknown>;
interface FrameReader {
  setHandler(h: (msg: Frame) => void): void;
}

let identity: ClientIdentity = { client: "unknown", clientVersion: "unknown" };
let socket: Socket | null = null;
let connecting: Promise<Socket> | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let backoffMs = BACKOFF_START_MS;
let inFlight = 0;
let nextRequestId = 1;
const pending = new Map<number, Pending>();

/** 2.4: remembered and sent to the extension in the hello. Never throws. */
export function setClientIdentity(next: ClientIdentity): void {
  identity = {
    client: next?.client || "unknown",
    clientVersion: next?.clientVersion || "unknown",
  };
}

/** 2.4 */
export async function callExtension(request: ToolRequest): Promise<unknown> {
  if (inFlight >= MAX_IN_FLIGHT) {
    throw new PipeError(
      "too_many_requests",
      `Too many tool calls are running at once (limit ${MAX_IN_FLIGHT}). Wait for some to finish, then try again.`,
    );
  }
  inFlight++;
  try {
    let s: Socket;
    try {
      s = await ensureConnected();
    } catch (err) {
      throw err instanceof PipeError
        ? err
        : new PipeError("host_unavailable", HOST_UNAVAILABLE_MESSAGE);
    }

    if (s !== socket || s.destroyed) {
      throw new PipeError("connection_lost", CONNECTION_LOST_MESSAGE);
    }

    const requestId = nextRequestId++;
    return await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new PipeError("extension_timeout", `Sprout did not answer within ${Math.round(callTimeoutMs / 1000)} seconds.`));
      }, callTimeoutMs);
      pending.set(requestId, { resolve, reject, timer });
      send(s, { type: "tool", requestId, tool: request.tool, args: request.args ?? {} });
    });
  } finally {
    inFlight--;
  }
}

/** 2.5 */
export function handleDisconnect(reason: string): void {
  const s = socket;
  socket = null;
  s?.destroy();

  for (const p of pending.values()) {
    clearTimeout(p.timer);
    p.reject(new PipeError("connection_lost", CONNECTION_LOST_MESSAGE));
  }
  pending.clear();

  console.error(`[pipe] disconnected: ${reason}`); // stderr only: stdout is the MCP transport
  scheduleReconnect();
}

// ---- internals ---------------------------------------------------------------

/** One shared in-flight connect for all concurrent callers. */
function ensureConnected(): Promise<Socket> {
  if (socket && !socket.destroyed) return Promise.resolve(socket);
  if (!connecting) {
    connecting = connect()
      .then((s) => {
        backoffMs = BACKOFF_START_MS;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        return s;
      })
      .finally(() => {
        connecting = null;
      });
  }
  return connecting;
}

async function connect(): Promise<Socket> {
  const secret = readSessionSecret();
  if (!secret) throw new PipeError("host_unavailable", HOST_UNAVAILABLE_MESSAGE);
  const s = await open(pipePath());
  const reader = frameReader(s);
  try {
    await handshake(s, reader, secret);
  } catch (err) {
    s.destroy();
    throw err;
  }
  socket = s; // set before returning so a close in the gap is still seen
  reader.setHandler(onMessage);
  s.once("close", () => {
    if (socket === s) handleDisconnect("socket closed");
  });
  return s;
}

function open(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = createConnection(path);
    s.setEncoding("utf8");
    const onError = () => {
      s.destroy();
      reject(new PipeError("host_unavailable", HOST_UNAVAILABLE_MESSAGE));
    };
    s.once("error", onError);
    s.once("connect", () => {
      s.off("error", onError);
      // Permanent listener: an unhandled 'error' would crash the process.
      // 'close' always follows and does the real work.
      s.on("error", () => {});
      resolve(s);
    });
  });
}

/**
 * Mutual HMAC (see host/pipe-server.ts): prove we hold the secret, then make
 * the host prove it too, so a fake host on the pipe never gets a hello.
 */
function handshake(s: Socket, reader: FrameReader, secret: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const myNonce = newNonce();
    let stage: "challenge" | "host-proof" | "welcome" = "challenge";

    const cleanup = () => {
      clearTimeout(timer);
      s.off("close", onClose);
      reader.setHandler(() => {});
    };
    const fail = (code: PipeErrorCode, message: string) => {
      cleanup();
      reject(new PipeError(code, message));
    };
    const onClose = () => fail("handshake_failed", "Sprout closed the connection during the handshake.");
    const timer = setTimeout(
      () => fail("handshake_failed", "Sprout did not answer the connection handshake in time."),
      HANDSHAKE_TIMEOUT_MS,
    );

    s.once("close", onClose);
    reader.setHandler((m) => {
      if (m.type === "error") {
        const text = typeof m.message === "string" ? m.message : "Sprout refused the connection.";
        return fail(text.startsWith("Protocol mismatch") ? "protocol_mismatch" : "handshake_failed", text);
      }
      if (stage === "challenge") {
        if (m.type !== "challenge" || typeof m.nonce !== "string") {
          return fail("handshake_failed", "Sprout sent an unexpected handshake frame.");
        }
        send(s, { type: "proof", proof: proofFor(secret, m.nonce), nonce: myNonce });
        stage = "host-proof";
        return;
      }
      if (stage === "host-proof") {
        if (m.type !== "host-proof" || typeof m.proof !== "string" || !verifyProof(secret, myNonce, m.proof)) {
          return fail("handshake_failed", "The process on the Sprout pipe could not prove it is the Sprout host.");
        }
        send(s, {
          type: "hello",
          protocol: PROTOCOL_VERSION,
          client: identity.client,
          clientVersion: identity.clientVersion,
          serverVersion: SERVER_VERSION,
          pid: process.pid,
        });
        stage = "welcome";
        return;
      }
      if (m.type !== "welcome") return fail("handshake_failed", "Sprout did not accept the hello.");
      cleanup();
      resolve();
    });
  });
}

function onMessage(m: Frame): void {
  if (m.type !== "reply" || typeof m.requestId !== "number") return;
  const p = pending.get(m.requestId);
  if (!p) return; // late reply after timeout
  pending.delete(m.requestId);
  clearTimeout(p.timer);
  if (typeof m.error === "string") {
    p.reject(new PipeError("extension_error", m.error || "Sprout reported an error running the tool."));
  } else {
    p.resolve(m.data);
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  const delay = backoffMs;
  backoffMs = Math.min(backoffMs * 2, BACKOFF_MAX_MS);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (socket) return;
    ensureConnected().catch(() => scheduleReconnect());
  }, delay);
  reconnectTimer.unref();
}

/** One reader per socket so no bytes are lost between handshake and steady state. */
function frameReader(s: Socket): FrameReader {
  let handler: (msg: Frame) => void = () => {};
  const lines = new LineReader();
  s.on("data", (chunk: string) => {
    let frames: unknown[];
    try {
      frames = lines.push(chunk);
    } catch {
      s.destroy(); // oversized line: drop the connection, "close" cleans up
      return;
    }
    for (const msg of frames) {
      if (msg && typeof msg === "object" && !Array.isArray(msg)) handler(msg as Frame);
    }
  });
  return { setHandler: (h) => (handler = h) };
}

function send(s: Socket, msg: Frame): void {
  if (s.destroyed || !s.writable) return;
  s.write(encodeLine(msg));
}

/** Tests only. */
export function setCallTimeoutForTests(ms: number): void {
  callTimeoutMs = ms;
}

/** Tests only: forget the connection and every pending call. */
export function resetPipeForTests(): void {
  const s = socket;
  socket = null;
  s?.removeAllListeners("close");
  s?.destroy();
  for (const p of pending.values()) clearTimeout(p.timer);
  pending.clear();
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  connecting = null;
  backoffMs = BACKOFF_START_MS;
  inFlight = 0;
}