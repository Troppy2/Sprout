/**
 * The per-session secret and the mutual HMAC handshake. Replaces the pasted
 * pairing token: the user never sees this value, and it never crosses the pipe.
 *
 * Read first:
 *  - https://nodejs.org/api/crypto.html#cryptorandombytessize-callback
 *  - https://nodejs.org/api/crypto.html#class-hmac
 *  - https://nodejs.org/api/crypto.html#cryptotimingsafeequala-b
 *  - https://nodejs.org/api/fs.html#fswritefilesyncfile-data-options (the `mode` option)
 *
 * Why HMAC and not "send the secret": a process that can open the pipe but not
 * read ~/.sprout/session must learn nothing, and a fake host must not be able
 * to collect the secret from a real server.
 */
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

/** Host side: write the secret 0600, replacing any stale file from a crash. */
export function writeSessionSecret(secret: string = newSecret(), file: string = sessionFilePath()): string {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, secret, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(file, 0o600); // mode is ignored when the file already existed
  } catch {
    // Windows: chmod is mostly a no-op; the file sits in the user's own profile.
  }
  return secret;
}

/** Server side. Missing or empty -> null. */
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

/** Constant time. Never throws. */
export function verifyProof(secret: string, nonce: string, proof: string): boolean {
  if (typeof proof !== "string" || proof.length !== 64 || !HEX.test(proof)) return false;
  const expected = Buffer.from(proofFor(secret, nonce), "hex");
  const given = Buffer.from(proof, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
