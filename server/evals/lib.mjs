// Pure helpers for the eval agent and runner. Tested in tests/unit/eval-agent.test.ts.

/** MCP tools -> OpenAI chat-completions function tools. */
export const toOpenAiTools = (tools) =>
  tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description ?? "", parameters: t.inputSchema ?? { type: "object" } },
  }));

/** One tool call as an OpenCode-style JSON line, so run.mjs scores both harnesses the same way. */
export const toolUseLine = (name, input, output) =>
  JSON.stringify({ type: "tool_use", part: { tool: `sprout.${name}`, state: { input, output } } });

export const textLine = (text) => JSON.stringify({ type: "text", part: { text } });

/** Text content of an MCP tool result, capped so one page cannot flood the context. */
export function resultText(result, cap = 20000) {
  let text = (result.content ?? [])
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
  if (result.isError) text = `Error: ${text}`;
  return text.length > cap ? `${text.slice(0, cap)}\n(cut at ${cap} chars)` : text;
}

// Sprout's own tools, plus OpenCode's code-mode wrappers that only call them.
const ALLOWED = /^(sprout[._]|execute$|skill$)/;

/** Tool names in a transcript that are not Sprout: a run with any is not a valid result. */
export function escapes(transcript) {
  const out = [];
  for (const line of transcript.split("\n")) {
    try {
      const ev = JSON.parse(line);
      const tool = ev.type === "tool_use" ? ev.part?.tool : undefined;
      if (tool && !ALLOWED.test(tool)) out.push(tool);
    } catch {}
  }
  return out;
}

/** JSON lines of a transcript, skipping anything that is not JSON. */
function events(transcript) {
  const out = [];
  for (const line of transcript.split("\n")) {
    try {
      out.push(JSON.parse(line));
    } catch {}
  }
  return out;
}

/** The model's own words in a transcript. Scoring uses this, so page text in tool output cannot pass a task. */
export const answerText = (transcript) =>
  events(transcript)
    .filter((ev) => ev?.type === "text" && typeof ev.part?.text === "string")
    .map((ev) => ev.part.text)
    .join("\n");

/** Characters the model received from tool outputs: the per-task cost from 3.9. */
export const toolChars = (transcript) =>
  events(transcript)
    .filter((ev) => ev?.type === "tool_use")
    .reduce((sum, ev) => sum + (typeof ev.part?.state?.output === "string" ? ev.part.state.output.length : 0), 0);

/** True when the provider failed during the run (rate limit, quota): the run is not a result. */
export const providerCut = (transcript) =>
  events(transcript).some((ev) => ev?.type === "error" && /^(provider\.|agent$)/.test(ev.error?.type ?? ""));

/** Pages bench.mjs reads: the two fixtures, plus one real page from --url. */
export function benchTargets(base, url) {
  const out = [
    { name: "long", url: `${base}/long.html`, findQuery: "item number 250 link" },
    { name: "clean", url: `${base}/scan-clean.html`, findQuery: "item number 250 link" },
  ];
  if (url) {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`--url must be http or https, got ${u.protocol}`);
    out.push({ name: u.hostname, url: u.href, findQuery: "search" });
  }
  return out;
}
