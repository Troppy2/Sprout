// Performance numbers for Sprout through the real stack:
// MCP stdio -> server -> named pipe -> native host -> Chrome extension -> CDP, and back.
//   node evals/bench.mjs [--base http://127.0.0.1:8788] [--n 200] [--url https://real.site/page]
// --url also measures one real page (look must be granted on its origin first).
// Needs the same setup as the evals (extension loaded, look granted on the fixture origin).
// Run it alone: a running eval batch shares the extension and skews the numbers.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resultText, benchTargets } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const base = arg("base", "http://127.0.0.1:8788");
const n = Number(arg("n", "200"));
const targets = benchTargets(base, arg("url", ""));

const client = new Client({ name: "sprout-bench", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(here, "..", "dist", "index.js")], stderr: "ignore" }));
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 60000 });
  const text = resultText(r, Infinity);
  if (r.isError) throw new Error(`${name}: ${text.slice(0, 200)}`);
  return text;
};
const timed = async (fn) => {
  const t = performance.now();
  const out = await fn();
  return [performance.now() - t, out];
};
const pct = (xs, p) => {
  const s = [...xs].sort((a, b) => a - b);
  return +s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))].toFixed(1);
};
const stats = (xs) => ({ n: xs.length, p50: pct(xs, 50), p95: pct(xs, 95), p99: pct(xs, 99), max: +Math.max(...xs).toFixed(1) });
const out = {};

// 1. Round trip through every layer, nothing else (ping is answered by the extension).
await call("ping");
const pings = [];
for (let i = 0; i < n; i++) pings.push((await timed(() => call("ping", { message: "b" })))[0]);
out.pingMs = stats(pings);

// 2. Throughput: many calls in flight at once.
for (const conc of [1, 10, 50]) {
  const total = Math.max(conc * 10, 100);
  const t = performance.now();
  let next = 0;
  await Promise.all(Array.from({ length: conc }, async () => {
    while (next++ < total) await call("ping");
  }));
  out[`throughput_c${conc}`] = { calls: total, callsPerSec: +(total / ((performance.now() - t) / 1000)).toFixed(1) };
}

// 3. Reading a page: first read (scan runs) vs later reads (scan cached), and size.
async function page({ url, findQuery }) {
  const opened = await call("tabs_create", { url });
  const tabId = Number(/tab (\d+)/.exec(opened)[1]);
  const [cold, map] = await timed(() => call("read_page", { tabId }));
  const warm = [];
  for (let i = 0; i < 20; i++) warm.push((await timed(() => call("read_page", { tabId })))[0]);
  // Everything an agent could pull: every chunk of every region.
  let full = 0;
  const regions = [...new Set([...map.matchAll(/\b(r\d+)\b/g)].map((m) => m[1]))];
  for (const region of regions) {
    let args = { tabId, region };
    for (let guard = 0; guard < 200; guard++) {
      const chunk = await call("read_page", args);
      full += chunk.length;
      const more = /more: read_page \{region: "(r\d+)", offset: (\d+)\}/.exec(chunk);
      if (!more) break;
      args = { tabId, region, offset: Number(more[2]) };
    }
  }
  const [textMs, text] = await timed(() => call("get_page_text", { tabId }));
  const finds = [];
  for (let i = 0; i < 20; i++) finds.push((await timed(() => call("find", { tabId, query: findQuery })))[0]);
  return {
    firstReadMs: +cold.toFixed(1),
    cachedReadMs: stats(warm),
    findMs: stats(finds),
    pageTextMs: +textMs.toFixed(1),
    mapChars: map.length,
    allRegionsChars: full,
    pageTextChars: text.length,
    mapVsAllRegions: `${(100 * (1 - map.length / full)).toFixed(1)}% smaller`,
  };
}
for (const t of targets) out[t.name] = await page(t);

await client.close();
const dir = join(here, "results", "bench");
mkdirSync(dir, { recursive: true });
const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
writeFileSync(file, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
console.log(`saved: ${file}`);
