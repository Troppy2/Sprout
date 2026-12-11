/**
 * Saved logins for autofill (decided 2026-11-15: logins only, MVP 1, act sites only).
 * The model only ever sees a handle such as "login_github_1". The extension
 * resolves the secret and types it; the value never crosses the transport.
 *
 * Phase 4, step 4.11. Tests: tests/unit/logins.test.ts.
 *
 * Honest limit: the key lives in the same Chrome profile, so encryption at rest
 * only stops a casual look at storage. The real protection is that the value
 * is never returned by any tool, log, or message.
 */

export const LOGINS_KEY = "logins";
export const VAULT_KEY_KEY = "vaultKey";

export interface SavedLogin {
  /** "login_<site>_<n>", what the model sees. */
  handle: string;
  /** Exact origin, e.g. "https://github.com". The handle works nowhere else. */
  origin: string;
  username: string;
  /** AES-GCM ciphertext + iv, base64. Never decrypted outside resolveForFill. */
  secret: { iv: string; data: string };
  /** First use per site asks in the approve window (like a grant). */
  approved: boolean;
  createdAt: number;
}

/** What tools and the dashboard may see. No secret, ever. */
export interface LoginHandle {
  handle: string;
  origin: string;
  username: string;
  approved: boolean;
}

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

const view = (l: SavedLogin): LoginHandle => ({ handle: l.handle, origin: l.origin, username: l.username, approved: l.approved });

async function readAll(): Promise<SavedLogin[]> {
  const raw = (await chrome.storage.local.get(LOGINS_KEY))[LOGINS_KEY];
  return Array.isArray(raw) ? (raw as SavedLogin[]).filter((l) => typeof l?.handle === "string" && typeof l?.origin === "string") : [];
}

async function writeAll(logins: SavedLogin[]): Promise<void> {
  await chrome.storage.local.set({ [LOGINS_KEY]: logins });
}

/** The AES-GCM key, generated once and stored as a JWK in chrome.storage.local. */
async function vaultKey(): Promise<CryptoKey> {
  const stored = (await chrome.storage.local.get(VAULT_KEY_KEY))[VAULT_KEY_KEY] as JsonWebKey | undefined;
  if (stored && typeof stored === "object") {
    return crypto.subtle.importKey("jwk", stored, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  }
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  await chrome.storage.local.set({ [VAULT_KEY_KEY]: await crypto.subtle.exportKey("jwk", key) });
  return key;
}

/** "https://www.github.com" -> "github"; "http://127.0.0.1:8787" -> "127_0_0_1". */
function siteSlug(origin: string): string {
  const host = new URL(origin).hostname.replace(/^www\./, "");
  const isIp = /^[\d.]+$/.test(host) || host.includes(":");
  const part = isIp ? host : host.split(".").slice(0, -1).pop() || host;
  return part.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "site";
}

function webOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("Site must be a web address such as https://github.com.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Site must start with https:// or http://.");
  return url.origin;
}

/** Extension pages only (dashboard). Encrypt, mint the handle, store. */
export async function saveLogin(origin: string, username: string, password: string): Promise<LoginHandle> {
  const site = webOrigin(origin);
  if (!username.trim()) throw new Error("Username is empty.");
  if (!password) throw new Error("Password is empty.");
  const key = await vaultKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(password)));
  const logins = await readAll();
  const slug = siteSlug(site);
  const used = new Set(logins.map((l) => l.handle));
  let n = 1;
  while (used.has(`login_${slug}_${n}`)) n++;
  const login: SavedLogin = {
    handle: `login_${slug}_${n}`,
    origin: site,
    username: username.trim(),
    secret: { iv: toB64(iv), data: toB64(data) },
    approved: false,
    createdAt: Date.now(),
  };
  await writeAll([...logins, login]);
  return view(login);
}

/** Dashboard delete. */
export async function deleteLogin(handle: string): Promise<void> {
  await writeAll((await readAll()).filter((l) => l.handle !== handle));
}

/** Dashboard list. No secret, ever. */
export async function listLogins(): Promise<LoginHandle[]> {
  return (await readAll()).map(view);
}

/** Handles for one origin (tabs_context shows them so the model knows they exist). */
export async function handlesFor(origin: string): Promise<LoginHandle[]> {
  return (await readAll()).filter((l) => l.origin === origin).map(view);
}

/** The handle as tools may see it, or null. */
export async function findHandle(handle: string): Promise<LoginHandle | null> {
  const l = (await readAll()).find((x) => x.handle === handle);
  return l ? view(l) : null;
}

/** The approve window's need=login Allow (via the worker). */
export async function approveLogin(handle: string): Promise<void> {
  const logins = await readAll();
  const l = logins.find((x) => x.handle === handle);
  if (!l) throw new Error(`No saved login "${handle}".`);
  l.approved = true;
  await writeAll(logins);
}

/**
 * The ONLY function that decrypts. Refuses (throws) unless: the handle exists;
 * `frameOrigin` (the origin of the frame that holds the field, not the tab URL)
 * equals the saved origin exactly; the login is approved. Returns the
 * plaintext to fill_credential and nowhere else.
 */
export async function resolveForFill(handle: string, frameOrigin: string): Promise<{ username: string; password: string }> {
  const l = (await readAll()).find((x) => x.handle === handle);
  if (!l) throw new Error(`No saved login "${handle}". The user adds logins on the Sprout dashboard.`);
  if (l.origin !== frameOrigin) throw new Error(`Refused: ${handle} is saved for ${l.origin}, and this field is on ${frameOrigin} (a different origin).`);
  if (!l.approved) throw new Error(`Refused: ${handle} is not approved for agents yet.`);
  try {
    const key = await vaultKey();
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(l.secret.iv) }, key, fromB64(l.secret.data));
    return { username: l.username, password: new TextDecoder().decode(plain) };
  } catch {
    throw new Error(`Refused: the saved login ${handle} could not be read. Ask the user to save it again on the dashboard.`);
  }
}
