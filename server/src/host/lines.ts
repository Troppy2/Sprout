/**
 * Newline-delimited JSON over the pipe (server <-> host). Plumbing written by
 * Claude (phase 2.0) because both sides need the same reader; read it, it is
 * the same "partial chunk" problem as framing.ts in a simpler shape.
 */
import { MAX_PIPE_LINE_BYTES } from "../protocol.js";

export class LineReader {
  private pending = "";

  /** Returns every complete JSON line. A line that is not JSON is dropped. */
  push(chunk: Buffer | string): unknown[] {
    this.pending += chunk.toString();
    if (Buffer.byteLength(this.pending) > MAX_PIPE_LINE_BYTES) {
      this.pending = "";
      throw new Error("Sprout pipe: a line exceeded the size limit; connection reset.");
    }

    const out: unknown[] = [];
    let newline = this.pending.indexOf("\n");
    while (newline !== -1) {
      const line = this.pending.slice(0, newline).trim();
      this.pending = this.pending.slice(newline + 1);
      if (line.length > 0) {
        try {
          out.push(JSON.parse(line));
        } catch {
          console.error("Sprout pipe: dropped a line that was not JSON.");
        }
      }
      newline = this.pending.indexOf("\n");
    }
    return out;
  }
}

export function encodeLine(message: unknown): string {
  return `${JSON.stringify(message)}\n`;
}
