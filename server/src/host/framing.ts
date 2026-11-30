/**
 * Chrome native messaging framing: every message is a 4-byte little-endian
 * length followed by that many bytes of UTF-8 JSON, on the host's stdin/stdout.
 *
 * Read first:
 *  - https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging#native-messaging-host-protocol
 *  - https://nodejs.org/api/buffer.html#bufreaduint32leoffset
 *
 * Trap: one stdin `data` chunk can hold half a frame, exactly one, or several,
 * and the split can land inside the 4-byte length itself.
 */
import { MAX_TO_EXTENSION_BYTES } from "../protocol.js";
import { Buffer } from "node:buffer";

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
      } catch (error) {
        console.error(`Failed to parse JSON: ${error}`);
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
