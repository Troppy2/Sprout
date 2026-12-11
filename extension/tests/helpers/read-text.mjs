// Plain file read for tests (the extension tsconfig has no Node types).
// Vitest turns CSS imports into empty strings, so style tests read the file directly.
import { readFileSync } from "node:fs";

export function readText(path) {
  return readFileSync(path, "utf8");
}
