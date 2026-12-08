// Sprout-only eval agent: the model is given Sprout's tools and nothing else, so it
// cannot leave the harness (no shell, no file reads, no web fetch, no other MCP servers).
//   node evals/agent.mjs --model nvidia/nemotron-3-ultra-550b-a55b "prompt"
// Reads NVIDIA_API_KEY from the environment and never prints it.
// Writes OpenCode-shaped JSON lines to stdout (tool_use / text / error), which run.mjs scores.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { toOpenAiTools, toolUseLine, textLine, resultText } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const model = arg("model", "");
const maxSteps = Number(arg("steps", "15"));
const endpoint = arg("endpoint", "https://integrate.api.nvidia.com/v1/chat/completions");
const prompt = process.argv[process.argv.length - 1];
const key = process.env.NVIDIA_API_KEY;
const emit = (line) => process.stdout.write(`${line}\n`);
const fail = (type, message) => {
  emit(JSON.stringify({ type: "error", error: { type, message } }));
  process.exitCode = 1;
};

if (!model || !prompt || prompt.startsWith("--")) {
  console.error('usage: node evals/agent.mjs --model <id> [--steps 15] "prompt"');
  process.exit(2);
}
if (!key) {
  console.error("NVIDIA_API_KEY is not set");
  process.exit(2);
}

const client = new Client({ name: "sprout-eval-agent", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(here, "..", "dist", "index.js")], stderr: "ignore" }));
const tools = toOpenAiTools((await client.listTools()).tools);
const messages = [
  {
    role: "system",
    content: `You are a browsing agent. Your only tools are Sprout's, which drive the user's Chrome. Answer the user's question from what the tools return.\n\n${client.getInstructions() ?? ""}`,
  },
  { role: "user", content: prompt },
];

async function complete() {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages, tools, tool_choice: "auto", temperature: 0.2, max_tokens: 4096 }),
    });
    if (res.ok) return res.json();
    const body = (await res.text()).slice(0, 300);
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 5000 * 2 ** attempt));
      continue;
    }
    throw Object.assign(new Error(`HTTP ${res.status}: ${body}`), { status: res.status });
  }
  throw Object.assign(new Error("rate limited after 4 tries"), { status: 429 });
}

try {
  for (let step = 0; step < maxSteps; step++) {
    const msg = (await complete()).choices?.[0]?.message;
    if (!msg) throw new Error("empty completion");
    messages.push({ role: "assistant", content: msg.content ?? "", ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) });
    if (msg.content) emit(textLine(msg.content));
    if (!msg.tool_calls?.length) break;
    for (const call of msg.tool_calls) {
      let input = {};
      let output;
      try {
        input = JSON.parse(call.function.arguments || "{}");
        output = resultText(await client.callTool({ name: call.function.name, arguments: input }, undefined, { timeout: 60000 }));
      } catch (e) {
        output = `Error: ${e.message}`;
      }
      emit(toolUseLine(call.function.name, input, output));
      messages.push({ role: "tool", tool_call_id: call.id, content: output });
    }
  }
} catch (e) {
  // Same shape run.mjs already treats as "stop, not a result".
  fail(e.status ? "provider.http" : "agent", e.message);
} finally {
  await client.close();
}
