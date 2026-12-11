import { z } from "zod";
import { describe, expect, it } from "vitest";
import { computerInput, fillCredentialInput, findInput, getPageTextInput, navigateInput, readPageInput, tabsCreateInput, waitForInput } from "../../src/schemas.js";

// Layer 1: the server-side half of the URL gate. A bad URL must be rejected
// before a request ever reaches Chrome (SEC-031).
describe("tool input schemas", () => {
  it("accepts a normal tabs_create request", () => {
    expect(tabsCreateInput.safeParse({}).success).toBe(true);
    expect(tabsCreateInput.safeParse({ url: "https://example.com" }).success).toBe(true);
    expect(tabsCreateInput.safeParse({ url: "about:blank" }).success).toBe(true);
  });

  it("rejects dangerous tabs_create URLs", () => {
    for (const url of ["file:///C:/Windows/win.ini", "javascript:alert(1)", "chrome://settings", "data:text/html,x"]) {
      const result = tabsCreateInput.safeParse({ url });
      expect(result.success, url).toBe(false);
    }
  });

  it("accepts a URL or a history keyword for navigate", () => {
    for (const url of ["https://example.com", "http://1.1.1.1/x", "back", "forward"]) {
      expect(navigateInput.safeParse({ tabId: 3, url }).success, url).toBe(true);
    }
  });

  it("leaves private hosts to the extension, which owns the allow-local switch (BS-C4)", () => {
    for (const url of ["http://127.0.0.1:8787", "http://localhost", "http://192.168.1.1"]) {
      expect(tabsCreateInput.safeParse({ url }).success, url).toBe(true);
      expect(navigateInput.safeParse({ tabId: 3, url }).success, url).toBe(true);
    }
  });

  it("rejects blocked schemes and non-integer tab ids for navigate", () => {
    expect(navigateInput.safeParse({ tabId: 3, url: "file:///etc/passwd" }).success).toBe(false);
    expect(navigateInput.safeParse({ tabId: 3, url: "javascript:alert(1)" }).success).toBe(false);
    expect(navigateInput.safeParse({ tabId: -1, url: "https://example.com" }).success).toBe(false);
    expect(navigateInput.safeParse({ tabId: 1.5, url: "https://example.com" }).success).toBe(false);
  });

  it("computer accepts only its known actions", () => {
    expect(computerInput.safeParse({ tabId: 1, action: "screenshot" }).success).toBe(true);
    expect(computerInput.safeParse({ tabId: 1, action: "javascript" }).success).toBe(false);
  });
});

describe("phase 3 reading schemas", () => {
  it("read_page takes a tab and optional region, offset, ref", () => {
    expect(readPageInput.safeParse({ tabId: 1 }).success).toBe(true);
    expect(readPageInput.safeParse({ tabId: 1, region: "r3", offset: 40 }).success).toBe(true);
    expect(readPageInput.safeParse({ tabId: 1, ref: "ref_12" }).success).toBe(true);
  });
  it("read_page rejects malformed region, ref, and offset", () => {
    for (const bad of [{ region: "main" }, { region: "r" }, { ref: "12" }, { ref: "ref_x" }, { offset: -1 }, { offset: 1.5 }]) {
      expect(readPageInput.safeParse({ tabId: 1, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it("get_page_text takes a tab and an optional region", () => {
    expect(getPageTextInput.safeParse({ tabId: 1 }).success).toBe(true);
    expect(getPageTextInput.safeParse({ tabId: 1, region: "r0" }).success).toBe(true);
    expect(getPageTextInput.safeParse({ tabId: 1, region: "x" }).success).toBe(false);
  });
  it("find needs a query of 1 to 200 characters", () => {
    expect(findInput.safeParse({ tabId: 1, query: "add to cart" }).success).toBe(true);
    expect(findInput.safeParse({ tabId: 1, query: "" }).success).toBe(false);
    expect(findInput.safeParse({ tabId: 1, query: "x".repeat(201) }).success).toBe(false);
  });
});

describe("phase 4 schemas (computer actions, fill_credential, wait_for)", () => {
  const ok = (v: unknown) => computerInput.safeParse(v).success;
  it("clicks take exactly one of ref or coordinate", () => {
    expect(ok({ tabId: 1, action: "left_click", ref: "ref_3" })).toBe(true);
    expect(ok({ tabId: 1, action: "double_click", coordinate: [10, 20] })).toBe(true);
    expect(ok({ tabId: 1, action: "right_click" })).toBe(false);
    expect(ok({ tabId: 1, action: "left_click", ref: "ref_3", coordinate: [1, 2] })).toBe(false);
    expect(ok({ tabId: 1, action: "left_click", coordinate: [-1, 2] })).toBe(false);
    expect(ok({ tabId: 1, action: "left_click", ref: "button" })).toBe(false);
  });
  it("type and key need text; key takes no coordinate", () => {
    expect(ok({ tabId: 1, action: "type", text: "hello" })).toBe(true);
    expect(ok({ tabId: 1, action: "type" })).toBe(false);
    expect(ok({ tabId: 1, action: "key", text: "Enter", ref: "ref_2" })).toBe(true);
    expect(ok({ tabId: 1, action: "key", text: "Enter", coordinate: [1, 1] })).toBe(false);
  });
  it("scroll needs a direction and a whole amount 1 to 10", () => {
    expect(ok({ tabId: 1, action: "scroll", scroll_direction: "down" })).toBe(true);
    expect(ok({ tabId: 1, action: "scroll", scroll_direction: "down", scroll_amount: 11 })).toBe(false);
    expect(ok({ tabId: 1, action: "scroll", scroll_direction: "sideways" })).toBe(false);
    expect(ok({ tabId: 1, action: "scroll" })).toBe(false);
  });
  it("duration is wait only, 0 to 10 seconds", () => {
    expect(ok({ tabId: 1, action: "wait", duration: 2 })).toBe(true);
    expect(ok({ tabId: 1, action: "wait", duration: 11 })).toBe(false);
    expect(ok({ tabId: 1, action: "left_click", ref: "ref_1", duration: 2 })).toBe(false);
  });
  it("fill_credential takes a handle, a ref and the field", () => {
    expect(fillCredentialInput.safeParse({ tabId: 1, handle: "login_github_1", ref: "ref_4", field: "password" }).success).toBe(true);
    expect(fillCredentialInput.safeParse({ tabId: 1, handle: "hunter2", ref: "ref_4", field: "password" }).success).toBe(false);
    expect(fillCredentialInput.safeParse({ tabId: 1, handle: "login_github_1", ref: "ref_4", field: "otp" }).success).toBe(false);
    expect(fillCredentialInput.safeParse({ tabId: 1, handle: "login_github_1", ref: "ref_4", field: "password", password: "x" }).success).toBe(false);
  });
  it("wait_for pairs each mode with its argument", () => {
    const w = (v: unknown) => waitForInput.safeParse(v).success;
    expect(w({ tabId: 1, until: "text_appears", text: "Your move" })).toBe(true);
    expect(w({ tabId: 1, until: "text_gone" })).toBe(false);
    expect(w({ tabId: 1, until: "ref_changes", ref: "ref_9" })).toBe(true);
    expect(w({ tabId: 1, until: "ref_changes" })).toBe(false);
    expect(w({ tabId: 1, until: "region_changes", region: "r2", since: "c_3", ignore: ["ref_1"], timeout_s: 30 })).toBe(true);
    expect(w({ tabId: 1, until: "region_changes", timeout_s: 31 })).toBe(false);
    expect(w({ tabId: 1, until: "region_changes", text: "x" })).toBe(false);
    expect(w({ tabId: 1, until: "region_changes", ignore: Array(11).fill("ref_1") })).toBe(false);
  });
});

describe("published JSON schema (BB-081)", () => {
  it("computer coordinate is a plain two-number array, not a tuple, so OpenAI clients keep the tool", () => {
    const json = z.toJSONSchema(computerInput, { target: "draft-7", io: "input" }) as { properties: Record<string, unknown> };
    expect(json.properties.coordinate).toMatchObject({ type: "array", items: { type: "number", minimum: 0 }, minItems: 2, maxItems: 2 });
    expect(JSON.stringify(json)).not.toContain('"items":[');
  });
});
