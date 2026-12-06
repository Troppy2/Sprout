/**
 * The host's listener: the only thing in Sprout that listens, and it is a
 * named pipe / Unix socket, never a TCP port.
 *
 * Read first:
 *  - https://nodejs.org/api/net.html#identifying-paths-for-ipc-connections
 *  - https://nodejs.org/api/net.html#servershandle-backlog-callback (listen on a path)
 *  - https://nodejs.org/api/net.html#event-error (EADDRINUSE on a pipe means another host owns it)
 *
 * Handshake (lines, see lines.ts and protocol.ts):
 *   host -> server  {type:"challenge", nonce: A}
 *   server -> host  {type:"proof", proof: HMAC(secret, A), nonce: B}
 *   host -> server  {type:"host-proof", proof: HMAC(secret, B)}
 *   server -> host  {type:"hello", ...}            -> onClient(conn, hello)
 * Anything else, a bad proof, or no hello within 5 s: close the socket.
 */
import { chmodSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import type { HelloFrame, ProofFrame } from "../protocol.js";
import { encodeLine, LineReader } from "./lines.js";
import { newNonce, proofFor, verifyProof } from "./session.js";

export interface PipeConnection {
  socket: net.Socket;
  /** Writes one frame as a line. Never throws: a dead socket drops the frame. */
  send: (frame: unknown) => void;
  /** Frames after the hello, one call per frame. Set by the router. */
  onFrame: (frame: unknown) => void;
  onClose: () => void;
}

export interface PipeServerOptions {
  pipePath: string;
  secret: string;
  onClient: (connection: PipeConnection, hello: HelloFrame) => void;
  /** Tests pass a short value. */
  helloTimeoutMs?: number;
}

const DEFAULT_HELLO_TIMEOUT_MS = 5_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidProof(
  frame: Record<string, unknown>,
  secret: string,
  hostNonce: string,
): frame is Record<string, unknown> & ProofFrame {
  return (
    frame.type === "proof" &&
    typeof frame.proof === "string" &&
    typeof frame.nonce === "string" &&
    frame.nonce.length >= 16 &&
    verifyProof(secret, hostNonce, frame.proof)
  );
}

function isHello(frame: Record<string, unknown>): frame is Record<string, unknown> & HelloFrame {
  return (
    frame.type === "hello" &&
    typeof frame.protocol === "string" &&
    typeof frame.client === "string" &&
    typeof frame.clientVersion === "string" &&
    typeof frame.serverVersion === "string" &&
    typeof frame.pid === "number"
  );
}

function handleSocket(socket: net.Socket, options: PipeServerOptions): void {
  const reader = new LineReader();
  const hostNonce = newNonce();
  let serverNonce = "";
  let stage: "proof" | "hello" | "open" | "closed" = "proof";

  const connection: PipeConnection = {
    socket,
    send: (frame) => {
      if (socket.destroyed || !socket.writable) return;
      try {
        socket.write(encodeLine(frame));
      } catch {
        // dead socket: drop
      }
    },
    onFrame: () => {},
    onClose: () => {},
  };

  const close = () => {
    if (stage === "closed") return;
    const wasOpen = stage === "open";
    stage = "closed";
    clearTimeout(timer);
    socket.destroy();
    if (wasOpen) connection.onClose();
  };

  const timer = setTimeout(close, options.helloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS);
  timer.unref();

  socket.on("error", () => {}); // "close" follows and does the work
  socket.on("close", close);

  socket.on("data", (chunk: Buffer) => {
    let frames: unknown[];
    try {
      frames = reader.push(chunk);
    } catch {
      close();
      return;
    }

    for (const frame of frames) {
      if (stage === "closed") return;
      if (stage === "open") {
        connection.onFrame(frame);
        continue;
      }
      if (!isRecord(frame)) return close();

      if (stage === "proof") {
        if (!isValidProof(frame, options.secret, hostNonce)) return close();
        serverNonce = frame.nonce;
        connection.send({ type: "host-proof", proof: proofFor(options.secret, serverNonce) });
        stage = "hello";
        continue;
      }

      // stage === "hello"
      if (!isHello(frame)) return close();
      clearTimeout(timer);
      stage = "open";
      options.onClient(connection, {
        type: "hello",
        protocol: frame.protocol,
        client: frame.client.slice(0, 64),
        clientVersion: frame.clientVersion.slice(0, 64),
        serverVersion: frame.serverVersion.slice(0, 64),
        pid: frame.pid,
      });
    }
  });

  connection.send({ type: "challenge", nonce: hostNonce });
}

export function startPipeServer(options: PipeServerOptions): Promise<net.Server> {
  const isUnixSocket = process.platform !== "win32" && !options.pipePath.startsWith("\\\\");

  if (isUnixSocket) {
    mkdirSync(path.dirname(options.pipePath), { recursive: true, mode: 0o700 });
    if (existsSync(options.pipePath)) unlinkSync(options.pipePath); // stale socket from a crash
  }

  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => handleSocket(socket, options));

    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") {
        console.error("[sprout-host] Another Chrome profile or Sprout host owns the pipe.");
      } else {
        console.error(`[sprout-host] pipe listen failed: ${error.message}`);
      }
      reject(error);
    });

    server.listen(options.pipePath, () => {
      if (isUnixSocket) {
        try {
          chmodSync(options.pipePath, 0o600);
        } catch {
          // folder is 0700 already
        }
      }
      server.on("error", (error) => console.error(`[sprout-host] pipe error: ${error.message}`));
      resolve(server);
    });
  });
}
