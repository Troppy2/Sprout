import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SPROUT_EXTENSION_ID } from "../../src/protocol.js";

describe("extension id (SEC-005)", () => {
  it("is the one Chrome derives from extension/manifest.json's key", () => {
    const manifest = JSON.parse(readFileSync(path.resolve("../extension/manifest.json"), "utf-8")) as { key: string };
    const digest = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex");
    const derived = [...digest.slice(0, 32)].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join("");
    expect(derived).toBe(SPROUT_EXTENSION_ID);
  });

  it("matches the id register-host writes into allowed_origins", () => {
    const setup = readFileSync(path.resolve("../scripts/setup.mjs"), "utf-8");
    expect(setup).toContain(`const EXTENSION_ID = "${SPROUT_EXTENSION_ID}"`);
  });
});
