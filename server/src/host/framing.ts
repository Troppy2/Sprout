/**
 * Chrome native messaging framing: a 4-byte little-endian length, then that
 * many bytes of UTF-8 JSON. One stdin chunk can hold part of a frame, one
 * frame, or several, and a split can land inside the length prefix.
 */
import { Buffer } from "node:buffer";
import { MAX_TO_EXTENSION_BYTES } from "../protocol.js";

export class FrameTooLargeError extends Error {
  constructor(bytes: number) {
    super(`Refused to send a ${bytes}-byte message to Chrome (limit ${MAX_TO_EXTENSION_BYTES}).`);
    this.name = "FrameTooLargeError";
  }
}

export class FrameReader {
  private buf = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.buf = Buffer.concat([this.buf, chunk]);
    const messages: unknown[] = [];

    while (this.buf.length >= 4) {
      const length = this.buf.readUInt32LE(0);
      if (this.buf.length < 4 + length) break;

      const body = this.buf.subarray(4, 4 + length);
      try {
        messages.push(JSON.parse(body.toString("utf8")));
      } catch {
        console.error(`[sprout-host] skipped a ${length}-byte frame that is not JSON`);
      }
      this.buf = this.buf.subarray(4 + length);
    }
    return messages;
  }
}

export function encodeFrame(message: unknown): Buffer {
  const json = JSON.stringify(message);
  if (json === undefined) throw new TypeError("Message is not JSON serializable.");

  const body = Buffer.from(json, "utf8");
  if (body.length > MAX_TO_EXTENSION_BYTES) throw new FrameTooLargeError(body.length);

  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}
