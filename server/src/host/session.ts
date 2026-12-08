import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { sessionFilePath } from "../paths.js";

const HEX = /^[0-9a-f]+$/i;

export function newSecret(): string {
  return randomBytes(32).toString("hex");
}

export function newNonce(): string {
  return randomBytes(16).toString("hex");
}

export function writeSessionSecret(secret: string = newSecret(), file: string = sessionFilePath()): string {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, secret, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {}
  return secret;
}

export function readSessionSecret(file: string = sessionFilePath()): string | null {
  try {
    const value = readFileSync(file, "utf8").trim();
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export function removeSessionSecret(file: string = sessionFilePath()): void {
  try {
    unlinkSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export function proofFor(secret: string, nonce: string): string {
  return createHmac("sha256", secret).update(nonce).digest("hex");
}

export function verifyProof(secret: string, nonce: string, proof: string): boolean {
  if (typeof proof !== "string" || proof.length !== 64 || !HEX.test(proof)) return false;
  const expected = Buffer.from(proofFor(secret, nonce), "hex");
  const given = Buffer.from(proof, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}