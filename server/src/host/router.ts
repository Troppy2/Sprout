/**
 * Routes calls between many MCP servers and the one extension.
 *
 * The one rule: a reply goes back ONLY to the client that sent the request.
 * Request ids are only unique per client, so everything is keyed by clientId.
 */
import { PROTOCOL_VERSION } from "../protocol.js";
import type { ExtensionFrame, HelloFrame, ToolFrame } from "../protocol.js";
import { FrameTooLargeError } from "./framing.js";
import type { PipeConnection } from "./pipe-server.js";

export interface RouterOptions {
  /** Sends one frame to the extension (encodeFrame + stdout in main.ts). */
  toExtension: (frame: ExtensionFrame) => void;
}

interface Client {
  connection: PipeConnection;
  hello: HelloFrame;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class Router {
  private nextClientId = 1;
  private readonly clients = new Map<number, Client>();

  constructor(private readonly options: RouterOptions) {}

  /** A server finished its handshake. Returns its clientId, or -1 if refused. */
  addClient(connection: PipeConnection, hello: HelloFrame): number {
    if (hello.protocol !== PROTOCOL_VERSION) {
      connection.send({
        type: "error",
        message: `Protocol mismatch: server speaks ${hello.protocol}, host speaks ${PROTOCOL_VERSION}. Update Sprout so both match.`,
      });
      connection.socket.end();
      return -1;
    }

    const clientId = this.nextClientId++;
    this.clients.set(clientId, { connection, hello });
    connection.onFrame = (frame) => this.fromClient(clientId, frame);
    connection.onClose = () => this.removeClient(clientId);

    connection.send({ type: "welcome", clientId });
    this.options.toExtension({
      type: "client-joined",
      clientId,
      client: hello.client,
      clientVersion: hello.clientVersion,
      serverVersion: hello.serverVersion,
    });
    return clientId;
  }

  /** A frame from server `clientId`. Only well-formed tool frames are forwarded. */
  fromClient(clientId: number, frame: unknown): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    if (
      !isRecord(frame) ||
      frame.type !== "tool" ||
      typeof frame.requestId !== "number" ||
      typeof frame.tool !== "string" ||
      !isRecord(frame.args)
    ) {
      console.error(`[sprout-host] dropped a malformed frame from client ${clientId}`);
      return;
    }

    const tool: ToolFrame = {
      type: "tool",
      requestId: frame.requestId,
      clientId,
      tool: frame.tool,
      args: frame.args,
    };

    try {
      this.options.toExtension(tool);
    } catch (error) {
      if (!(error instanceof FrameTooLargeError)) throw error;
      client.connection.send({
        type: "reply",
        requestId: tool.requestId,
        clientId,
        error: error.message,
      });
    }
  }

  /** A frame from the extension. A reply goes to its clientId only. */
  fromExtension(frame: unknown): void {
    if (!isRecord(frame) || frame.type !== "reply") {
      console.error(`[sprout-host] dropped a non-reply frame from the extension`);
      return;
    }

    const client = typeof frame.clientId === "number" ? this.clients.get(frame.clientId) : undefined;
    if (!client) {
      console.error(`[sprout-host] dropped a reply for unknown or departed client ${String(frame.clientId)}`);
      return;
    }
    client.connection.send(frame);
  }

  /** Socket closed. Forget the client and tell the extension. Safe to call twice. */
  removeClient(clientId: number): void {
    if (!this.clients.delete(clientId)) return;
    this.options.toExtension({ type: "client-left", clientId });
  }

  /** The extension went away (Chrome closing). Tell every server, then close it. */
  closeAll(reason: string): void {
    const clients = [...this.clients.values()];
    this.clients.clear();
    for (const { connection } of clients) {
      connection.send({ type: "error", message: `Chrome closed the connection: ${reason}` });
      connection.socket.end();
    }
  }
}

export type { ToolFrame };
