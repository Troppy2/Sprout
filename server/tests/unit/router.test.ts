import { afterEach, describe, it, expect, vi } from "vitest";
import { Router } from "../../src/host/router.js";
import { FrameTooLargeError } from "../../src/host/framing.js";
import { PROTOCOL_VERSION } from "../../src/protocol.js";
import type { ExtensionFrame, HelloFrame } from "../../src/protocol.js";
import type { PipeConnection } from "../../src/host/pipe-server.js";

function fakeConnection() {
  const end = vi.fn();
  const connection = {
    socket: { end },
    send: vi.fn(),
    onFrame: () => {},
    onClose: () => {},
  };
  return { connection: connection as unknown as PipeConnection, send: connection.send, end };
}

function hello(protocol = PROTOCOL_VERSION, client = "opencode"): HelloFrame {
  return { type: "hello", protocol, client, clientVersion: "1.0.0", serverVersion: "0.1.0", pid: 1 };
}

function setup() {
  const toExtension = vi.fn<(frame: ExtensionFrame) => void>();
  return { router: new Router({ toExtension }), toExtension };
}

function tool(requestId: number, extra: Record<string, unknown> = {}) {
  return { type: "tool", requestId, tool: "tabs_context", args: {}, ...extra };
}

afterEach(() => vi.restoreAllMocks());

describe("Router", () => {
  it("addClient answers welcome and tells the extension client-joined", () => {
    const { router, toExtension } = setup();
    const a = fakeConnection();

    const id = router.addClient(a.connection, hello());

    expect(a.send).toHaveBeenCalledWith({ type: "welcome", clientId: id });
    expect(toExtension).toHaveBeenCalledWith({
      type: "client-joined",
      clientId: id,
      client: "opencode",
      clientVersion: "1.0.0",
      serverVersion: "0.1.0",
    });
  });

  it("a protocol mismatch gets an error naming both versions and is closed", () => {
    const { router, toExtension } = setup();
    const a = fakeConnection();

    expect(router.addClient(a.connection, hello("sprout.v1"))).toBe(-1);

    const sent = a.send.mock.calls[0][0];
    expect(sent.type).toBe("error");
    expect(sent.message).toContain("sprout.v1");
    expect(sent.message).toContain(PROTOCOL_VERSION);
    expect(a.end).toHaveBeenCalled();
    expect(toExtension).not.toHaveBeenCalled();
  });

  it("fromClient stamps the real clientId, even if the server sent a different one", () => {
    const { router, toExtension } = setup();
    const a = fakeConnection();
    const id = router.addClient(a.connection, hello());
    toExtension.mockClear();

    a.connection.onFrame(tool(1, { clientId: 999, extra: "dropped" }));

    expect(toExtension).toHaveBeenCalledWith({
      type: "tool",
      requestId: 1,
      clientId: id,
      tool: "tabs_context",
      args: {},
    });
  });

  it("fromClient drops frames that are not well-formed tool calls", () => {
    const { router, toExtension } = setup();
    const a = fakeConnection();
    router.addClient(a.connection, hello());
    toExtension.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});

    a.connection.onFrame({ type: "reply", requestId: 1 });
    a.connection.onFrame({ type: "tool", tool: "x", args: {} });
    a.connection.onFrame(null);

    expect(toExtension).not.toHaveBeenCalled();
  });

  it("two clients with the same requestId each get only their own reply", () => {
    const { router } = setup();
    const a = fakeConnection();
    const b = fakeConnection();
    const idA = router.addClient(a.connection, hello());
    const idB = router.addClient(b.connection, hello(PROTOCOL_VERSION, "codex"));
    a.send.mockClear();
    b.send.mockClear();

    a.connection.onFrame(tool(1));
    b.connection.onFrame(tool(1));
    const replyA = { type: "reply", requestId: 1, clientId: idA, data: "for A" };
    const replyB = { type: "reply", requestId: 1, clientId: idB, data: "for B" };
    router.fromExtension(replyB);
    router.fromExtension(replyA);

    expect(a.send.mock.calls).toEqual([[replyA]]);
    expect(b.send.mock.calls).toEqual([[replyB]]);
  });

  it("a reply for a departed client is dropped", () => {
    const { router } = setup();
    const a = fakeConnection();
    const id = router.addClient(a.connection, hello());
    a.connection.onClose();
    a.send.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});

    router.fromExtension({ type: "reply", requestId: 1, clientId: id, data: 1 });

    expect(a.send).not.toHaveBeenCalled();
  });

  it("fromExtension drops unknown clientIds with one stderr line", () => {
    const { router } = setup();
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});

    router.fromExtension({ type: "reply", requestId: 1, clientId: 42, data: 1 });

    expect(stderr).toHaveBeenCalledTimes(1);
  });

  it("removeClient tells the extension client-left, once", () => {
    const { router, toExtension } = setup();
    const a = fakeConnection();
    const id = router.addClient(a.connection, hello());
    toExtension.mockClear();

    router.removeClient(id);
    router.removeClient(id);

    expect(toExtension.mock.calls).toEqual([[{ type: "client-left", clientId: id }]]);
  });

  it("an oversize tool frame becomes an error reply to that client only", () => {
    const { router, toExtension } = setup();
    const a = fakeConnection();
    const b = fakeConnection();
    const idA = router.addClient(a.connection, hello());
    router.addClient(b.connection, hello(PROTOCOL_VERSION, "codex"));
    a.send.mockClear();
    b.send.mockClear();
    toExtension.mockImplementation((frame) => {
      if (frame.type === "tool") throw new FrameTooLargeError(2 * 1024 * 1024);
    });

    a.connection.onFrame(tool(7));

    expect(a.send).toHaveBeenCalledTimes(1);
    const reply = a.send.mock.calls[0][0];
    expect(reply).toMatchObject({ type: "reply", requestId: 7, clientId: idA });
    expect(reply.error).toMatch(/Refused to send/);
    expect(b.send).not.toHaveBeenCalled();
  });

  it("closeAll tells and closes every client connection", () => {
    const { router, toExtension } = setup();
    const a = fakeConnection();
    const b = fakeConnection();
    router.addClient(a.connection, hello());
    router.addClient(b.connection, hello(PROTOCOL_VERSION, "codex"));
    a.send.mockClear();
    b.send.mockClear();
    toExtension.mockClear();

    router.closeAll("Chrome exited");
    a.connection.onClose();

    for (const c of [a, b]) {
      expect(c.send).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
      expect(c.end).toHaveBeenCalled();
    }
    expect(toExtension).not.toHaveBeenCalled();
  });
});
