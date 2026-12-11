import { describe, expect, it } from "vitest";
import { parseApproval } from "../../src/approve/parse";

describe("parseApproval", () => {
  it("reads origin and need", () => {
    expect(parseApproval("?origin=https%3A%2F%2Fexample.com&need=act")).toEqual({
      origin: "https://example.com",
      need: "act",
      detail: undefined,
    });
  });

  it("unknown or missing need falls back to look", () => {
    expect(parseApproval("?origin=https%3A%2F%2Fa.com&need=root")?.need).toBe("look");
    expect(parseApproval("?origin=https%3A%2F%2Fa.com")?.need).toBe("look");
  });

  it("rejects a missing or non-web origin", () => {
    expect(parseApproval("?need=look")).toBeNull();
    expect(parseApproval("?origin=javascript%3Aalert(1)")).toBeNull();
    expect(parseApproval("?origin=https%3A%2F%2Fa.com%2Fpath")).toBeNull();
  });

  it("keeps detail as plain text, capped", () => {
    const detail = "<img src=x onerror=alert(1)>".repeat(50);
    const parsed = parseApproval(`?origin=https%3A%2F%2Fa.com&need=look&detail=${encodeURIComponent(detail)}`);
    expect(parsed?.detail?.length).toBeLessThanOrEqual(200);
    expect(parsed?.detail?.startsWith("<img")).toBe(true);
  });
});

describe("parseApproval: move and scan prompts (3.12, 3.13)", () => {
  const o = encodeURIComponent("https://b.example");
  it("need=move carries the from origin and the agent", () => {
    const p = parseApproval(`?origin=${o}&need=move&from=${encodeURIComponent("https://a.example")}&agent=opencode%231`);
    expect(p).toMatchObject({ need: "move", origin: "https://b.example", from: "https://a.example", agent: "opencode#1" });
  });
  it("need=move without a valid from origin is rejected", () => {
    expect(parseApproval(`?origin=${o}&need=move&from=javascript%3Ax&agent=a`)).toBeNull();
    expect(parseApproval(`?origin=${o}&need=move&agent=a`)).toBeNull();
  });
  it("a from of 'unknown' (taint unreadable) is allowed and shown as such", () => {
    expect(parseApproval(`?origin=${o}&need=move&from=unknown&agent=a`)?.from).toBe("unknown");
  });
  it("need=scan carries the cache key", () => {
    const key = "1|https://b.example/p|abc";
    const p = parseApproval(`?origin=${o}&need=scan&key=${encodeURIComponent(key)}&detail=x`);
    expect(p).toMatchObject({ need: "scan", key });
  });
  it("need=scan without a key, or with a key for another origin, is rejected", () => {
    expect(parseApproval(`?origin=${o}&need=scan`)).toBeNull();
    expect(parseApproval(`?origin=${o}&need=scan&key=${encodeURIComponent("1|https://evil.example/|h")}`)).toBeNull();
  });
});

it("need=scan keeps only well-formed rule ids", () => {
  const key = encodeURIComponent("1|https://b.example/p|abc");
  const p = parseApproval(`?origin=${encodeURIComponent("https://b.example")}&need=scan&key=${key}&rules=override-phrase,<img>,names-tools`);
  expect(p?.rules).toEqual(["override-phrase", "names-tools"]);
});

describe("parseApproval: one-off confirms (4.6 submit, 4.10 echo, 4.11 login)", () => {
  const o = encodeURIComponent("https://shop.example");
  const id = "3f2b8c1e-9a4d-4c6e-8f1a-2b3c4d5e6f70";
  it.each(["submit", "echo", "login"])("need=%s carries the prompt id", (need) => {
    const p = parseApproval(`?origin=${o}&need=${need}&id=${id}&detail=Place%20order`);
    expect(p).toMatchObject({ origin: "https://shop.example", need, id, detail: "Place order" });
  });
  it("a confirm without a valid id is rejected (nobody could receive the answer)", () => {
    expect(parseApproval(`?origin=${o}&need=submit`)).toBeNull();
    expect(parseApproval(`?origin=${o}&need=echo&id=not-a-uuid`)).toBeNull();
  });
});

describe("confirmCopy", () => {
  it("states each confirm in words the page cannot choose, with detail as data", async () => {
    const { confirmCopy } = await import("../../src/approve/parse");
    expect(confirmCopy({ origin: "https://a.example", need: "submit", id: "x", detail: "Buy now" })).toEqual({
      title: "Confirm a submit",
      lead: "An AI agent wants to press \"Buy now\" on",
    });
    expect(confirmCopy({ origin: "https://a.example", need: "echo", id: "x", detail: "evil.example/x" }).lead).toBe(
      "This text came from https://a.example: \"evil.example/x\". Use it?",
    );
    expect(confirmCopy({ origin: "https://a.example", need: "login", id: "x", detail: "sam" }).lead).toBe(
      "Let agents sign in to https://a.example as sam?",
    );
  });
});
