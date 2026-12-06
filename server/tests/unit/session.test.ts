// Phase 2, step 2.2. SPROUT_HOME-free: every test passes an explicit file in a temp dir.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  newNonce,
  newSecret,
  proofFor,
  readSessionSecret,
  removeSessionSecret,
  verifyProof,
  writeSessionSecret,
} from "../../src/host/session.js";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "sprout-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("session secret", () => {
  it("writeSessionSecret creates the folder and file; readSessionSecret returns the same value", () => {
    const file = path.join(dir, "nested", "session");
    const secret = writeSessionSecret(undefined, file);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(readSessionSecret(file)).toBe(secret);
  });

  it("a second write overwrites a stale secret", () => {
    const file = path.join(dir, "session");
    writeSessionSecret("a".repeat(64), file);
    writeSessionSecret("b".repeat(64), file);
    expect(readSessionSecret(file)).toBe("b".repeat(64));
  });

  it("readSessionSecret returns null when the file is missing or empty", () => {
    const file = path.join(dir, "session");
    expect(readSessionSecret(file)).toBeNull();
    writeFileSync(file, "  \n");
    expect(readSessionSecret(file)).toBeNull();
  });

  it("removeSessionSecret ignores a missing file", () => {
    const file = path.join(dir, "session");
    expect(() => removeSessionSecret(file)).not.toThrow();
    writeSessionSecret(undefined, file);
    removeSessionSecret(file);
    expect(existsSync(file)).toBe(false);
  });
});

describe("proofs", () => {
  const secret = newSecret();
  const nonce = newNonce();

  it("verifyProof accepts proofFor(secret, nonce)", () => {
    expect(verifyProof(secret, nonce, proofFor(secret, nonce))).toBe(true);
  });

  it("verifyProof rejects a proof made with another secret", () => {
    expect(verifyProof(secret, nonce, proofFor(newSecret(), nonce))).toBe(false);
  });

  it("verifyProof rejects a proof for another nonce", () => {
    expect(verifyProof(secret, nonce, proofFor(secret, newNonce()))).toBe(false);
  });

  it("verifyProof returns false (never throws) for short or non-hex input", () => {
    for (const bad of ["", "abc", "z".repeat(64), proofFor(secret, nonce).slice(2)]) {
      expect(verifyProof(secret, nonce, bad)).toBe(false);
    }
    expect(verifyProof(secret, nonce, undefined as unknown as string)).toBe(false);
  });
});
