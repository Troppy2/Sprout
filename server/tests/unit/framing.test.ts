import { describe, it, expect } from "vitest";
import { FrameReader, FrameTooLargeError, encodeFrame } from "../../src/host/framing.js";

function frameBytes(body: string): Buffer {
  const header = Buffer.alloc(4);
  header.writeUInt32LE(Buffer.byteLength(body));
  return Buffer.concat([header, Buffer.from(body)]);
}

describe("FrameReader", () => {
  it("returns one message from one whole frame", () => {
    const reader = new FrameReader();
    expect(reader.push(frameBytes('{"hi":1}'))).toEqual([{ hi: 1 }]);
  });

  it("waits when a frame arrives in two chunks", () => {
    const bytes = frameBytes('{"hi":1}');
    const reader = new FrameReader();

    expect(reader.push(bytes.subarray(0, 5))).toEqual([]);
    expect(reader.push(bytes.subarray(5))).toEqual([{ hi: 1 }]);
  });

  it("handles a split inside the 4-byte length prefix", () => {
    const bytes = frameBytes('{"hi":1}');
    const reader = new FrameReader();

    expect(reader.push(bytes.subarray(0, 2))).toEqual([]);
    expect(reader.push(bytes.subarray(2))).toEqual([{ hi: 1 }]);
  });

  it("returns three messages from one chunk holding three frames", () => {
    const bytes = Buffer.concat([
      frameBytes('{"hi":1}'),
      frameBytes('{"hi":2}'),
      frameBytes('{"hi":3}'),
    ]);
    const reader = new FrameReader();

    expect(reader.push(bytes)).toEqual([{ hi: 1 }, { hi: 2 }, { hi: 3 }]);
  });

  it("skips a frame whose body is not JSON and keeps reading", () => {
    const bytes = Buffer.concat([
      frameBytes('{"hi":1}'),
      frameBytes("not JSON"),
      frameBytes('{"hi":2}'),
    ]);
    const reader = new FrameReader();

    expect(reader.push(bytes)).toEqual([{ hi: 1 }, { hi: 2 }]);
  });
});

describe("encodeFrame", () => {
  it("prefixes the UTF-8 byte length, not the string length", () => {
    const frame = { emoji: "😀" };
    const encoded = encodeFrame(frame);
    const body = JSON.stringify(frame);

    expect(encoded.readUInt32LE(0)).toBe(Buffer.byteLength(body));
    expect(encoded.subarray(4).toString("utf8")).toBe(body);
  });

  it("round-trips through FrameReader", () => {
    const frame = { hi: 1 };
    const reader = new FrameReader();

    expect(reader.push(encodeFrame(frame))).toEqual([frame]);
  });

  it("throws FrameTooLargeError over 1 MB", () => {
    const frame = { data: "a".repeat(1024 * 1024 + 1) };

    expect(() => encodeFrame(frame)).toThrow(FrameTooLargeError);
  });
});
