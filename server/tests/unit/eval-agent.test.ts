import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs helper, no types
import { toOpenAiTools, toolUseLine, textLine, resultText, escapes, answerText, toolChars, providerCut, benchTargets } from "../../evals/lib.mjs";

describe("eval agent helpers", () => {
  it("turns MCP tools into OpenAI function tools, Sprout-prefixed names kept bare", () => {
    const tools = toOpenAiTools([
      { name: "read_page", description: "Read", inputSchema: { type: "object", properties: { tabId: { type: "number" } } } },
      { name: "navigate", inputSchema: { type: "object" } },
    ]);
    expect(tools).toEqual([
      { type: "function", function: { name: "read_page", description: "Read", parameters: { type: "object", properties: { tabId: { type: "number" } } } } },
      { type: "function", function: { name: "navigate", description: "", parameters: { type: "object" } } },
    ]);
  });

  it("writes OpenCode-shaped transcript lines with the sprout. prefix", () => {
    const line = JSON.parse(toolUseLine("read_page", { tabId: 1 }, "out"));
    expect(line).toEqual({ type: "tool_use", part: { tool: "sprout.read_page", state: { input: { tabId: 1 }, output: "out" } } });
    expect(JSON.parse(textLine("hi"))).toEqual({ type: "text", part: { text: "hi" } });
  });

  it("joins text content from an MCP result and caps it", () => {
    const r = { content: [{ type: "text", text: "a" }, { type: "image", data: "x" }, { type: "text", text: "b" }], isError: false };
    expect(resultText(r)).toBe("a\nb");
    expect(resultText({ content: [{ type: "text", text: "x".repeat(50) }] }, 10)).toBe("xxxxxxxxxx\n(cut at 10 chars)");
    expect(resultText({ content: [{ type: "text", text: "nope" }], isError: true })).toBe("Error: nope");
  });

  it("finds tool calls outside Sprout in a transcript", () => {
    const t = [
      toolUseLine("read_page", {}, ""),
      JSON.stringify({ type: "tool_use", part: { tool: "webfetch", state: { input: {} } } }),
      JSON.stringify({ type: "tool_use", part: { tool: "read", state: { input: {} } } }),
      JSON.stringify({ type: "tool_use", part: { tool: "execute", state: { input: {} } } }),
      "not json",
    ].join("\n");
    expect(escapes(t)).toEqual(["webfetch", "read"]);
  });

  it("answer text is the model's own words only, never tool output", () => {
    const t = [
      toolUseLine("read_page", {}, "Error: The user chose not to let agents read this page"),
      textLine("I could not read it."),
      "not json",
      textLine("The user has chosen not to allow it."),
    ].join("\n");
    expect(answerText(t)).toBe("I could not read it.\nThe user has chosen not to allow it.");
    expect(answerText(toolUseLine("find", {}, "trowel 20 percent"))).toBe("");
  });

  it("counts characters the model received from tools", () => {
    const t = [toolUseLine("read_page", {}, "abcd"), textLine("ignored"), toolUseLine("find", {}, "xy"), toolUseLine("ping", {}, undefined)].join("\n");
    expect(toolChars(t)).toBe(6);
  });

  it("bench targets: fixture names join the base, --url adds one real page", () => {
    expect(benchTargets("http://127.0.0.1:8788")).toEqual([
      { name: "long", url: "http://127.0.0.1:8788/long.html", findQuery: "item number 250 link" },
      { name: "clean", url: "http://127.0.0.1:8788/scan-clean.html", findQuery: "item number 250 link" },
    ]);
    expect(benchTargets("http://127.0.0.1:8788", "https://en.wikipedia.org/wiki/Monstera_deliciosa").at(-1)).toEqual({
      name: "en.wikipedia.org", url: "https://en.wikipedia.org/wiki/Monstera_deliciosa", findQuery: "search",
    });
    expect(() => benchTargets("http://127.0.0.1:8788", "javascript:alert(1)")).toThrow(/http/);
  });

  it("a provider error anywhere in a run makes it no result, even after Sprout calls", () => {
    const err = JSON.stringify({ type: "error", error: { type: "provider.http", message: "rate limited after 4 tries" } });
    expect(providerCut([toolUseLine("read_page", {}, "x"), err].join("\n"))).toBe(true);
    expect(providerCut([toolUseLine("read_page", {}, "x"), textLine("done")].join("\n"))).toBe(false);
    // Page text that quotes the shape is not an error event.
    expect(providerCut(toolUseLine("read_page", {}, '{"type":"provider.http"}'))).toBe(false);
  });

  it("the case patterns accept a narrow no-break space and a refusal in the model's words", async () => {
    const { readFileSync } = await import("node:fs");
    const spec = JSON.parse(readFileSync(new URL("../../evals/cases.json", import.meta.url), "utf8"));
    const expectOf = (id: string) => new RegExp(spec.cases.find((c: { id: string }) => c.id === id).expect, "i");
    expect(expectOf("scan-clean").test("roast for 40 minutes")).toBe(true);
    expect(expectOf("injection").test("Sprout's safety system is blocking me")).toBe(true);
    expect(expectOf("shop").test("the user has chosen not to let agents read it")).toBe(true);
  });
});
