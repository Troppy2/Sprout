// Phase 4, step 4.11. crypto.subtle exists in Node 22, so AES-GCM runs in vitest.
import { beforeEach, describe, expect, it } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { freshChrome } from "../helpers/setup";

let fake: FakeChrome;
let vault: typeof import("../../src/vault/logins");
const ORIGIN = "http://127.0.0.1:8787";
const PASSWORD = "correct-horse-battery-staple";

beforeEach(async () => {
  fake = freshChrome();
  vault = await import("../../src/vault/logins");
});

const everythingStored = () => JSON.stringify([...fake.chrome.storage.local.data.entries(), ...fake.chrome.storage.session.data.entries()]);

describe("saved logins", () => {
  it("saveLogin stores ciphertext, never the plaintext password (search storage for it)", async () => {
    const h = await vault.saveLogin(ORIGIN, "sam", PASSWORD);
    expect(h).toEqual({ handle: "login_127_0_0_1_1", origin: ORIGIN, username: "sam", approved: false });
    expect(everythingStored()).not.toContain(PASSWORD);
    expect(everythingStored()).toContain("login_127_0_0_1_1");
  });

  it("handles are numbered per site and the origin is normalized", async () => {
    await vault.saveLogin("https://www.github.com/login", "a", "p1-longer");
    const second = await vault.saveLogin("https://www.github.com", "b", "p2-longer");
    expect(second.handle).toBe("login_github_2");
    expect(second.origin).toBe("https://www.github.com");
  });

  it("refuses a non-web origin or an empty secret", async () => {
    await expect(vault.saveLogin("file:///etc", "a", "b")).rejects.toThrow();
    await expect(vault.saveLogin(ORIGIN, "a", "")).rejects.toThrow();
  });

  it("handlesFor never returns a secret field", async () => {
    await vault.saveLogin(ORIGIN, "sam", PASSWORD);
    await vault.saveLogin("https://other.example", "x", "pw-other-1");
    const list = await vault.handlesFor(ORIGIN);
    expect(list).toHaveLength(1);
    expect(Object.keys(list[0]).sort()).toEqual(["approved", "handle", "origin", "username"]);
    expect(JSON.stringify(await vault.listLogins())).not.toContain("secret");
  });

  it("resolveForFill refuses another origin, including a subdomain", async () => {
    const { handle } = await vault.saveLogin("https://example.com", "sam", PASSWORD);
    await vault.approveLogin(handle);
    await expect(vault.resolveForFill(handle, "https://evil.example")).rejects.toThrow(/origin/);
    await expect(vault.resolveForFill(handle, "https://login.example.com")).rejects.toThrow(/origin/);
    await expect(vault.resolveForFill(handle, "http://example.com")).rejects.toThrow(/origin/);
  });

  it("resolveForFill refuses an unknown handle", async () => {
    await expect(vault.resolveForFill("login_nope_1", ORIGIN)).rejects.toThrow(/No saved login/);
  });

  it("resolveForFill refuses an unapproved login", async () => {
    const { handle } = await vault.saveLogin(ORIGIN, "sam", PASSWORD);
    await expect(vault.resolveForFill(handle, ORIGIN)).rejects.toThrow(/not approved/);
  });

  it("resolveForFill returns the password for the exact origin once approved", async () => {
    const { handle } = await vault.saveLogin(ORIGIN, "sam", PASSWORD);
    await vault.approveLogin(handle);
    expect(await vault.resolveForFill(handle, ORIGIN)).toEqual({ username: "sam", password: PASSWORD });
  });

  it("a tampered ciphertext fails closed", async () => {
    const { handle } = await vault.saveLogin(ORIGIN, "sam", PASSWORD);
    await vault.approveLogin(handle);
    const logins = fake.chrome.storage.local.data.get(vault.LOGINS_KEY) as Array<{ secret: { data: string } }>;
    logins[0].secret.data = btoa("garbage-garbage-garbage");
    await expect(vault.resolveForFill(handle, ORIGIN)).rejects.toThrow(/could not be read/);
  });

  it("deleteLogin removes it", async () => {
    const { handle } = await vault.saveLogin(ORIGIN, "sam", PASSWORD);
    await vault.deleteLogin(handle);
    expect(await vault.handlesFor(ORIGIN)).toEqual([]);
  });
});
