/**
 * read_page {tabId, region?, offset?, ref?}
 *
 * - No region: the page map (cdp/pagemap.ts renderMap), with the scan line on top.
 * - region "r3": that region's elements, MAX_CHUNK at a time from offset.
 * - ref "ref_12": that node and its descendants only.
 * Every output: hidden text already dropped (security/hidden.ts), sensitive
 * values replaced with [hidden] (security/sensitive.ts), wrapped by
 * security/untrusted.ts, then markRead() for origin pinning. The pipeline is
 * tools/reading.ts.
 */
import { MAX_CHUNK, renderChunk, renderMap, renderNode } from "../cdp/pagemap";
import { resolveRef } from "../cdp/refs";
import { DEFAULT_CONTEXT, type ToolContext } from "../lib/group";
import { optionalString } from "./args";
import { findRegion, finish, readForAgent } from "./reading";

function optionalOffset(args: unknown): number {
  const v = typeof args === "object" && args !== null ? (args as Record<string, unknown>).offset : undefined;
  if (v === undefined) return 0;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error("offset must be a non-negative integer.");
  return v;
}

export async function readPage(args: unknown, ctx: ToolContext = DEFAULT_CONTEXT): Promise<string> {
  const region = optionalString(args, "region");
  const ref = optionalString(args, "ref");
  const offset = optionalOffset(args);
  if (region !== undefined && !/^r\d+$/.test(region)) throw new Error('region looks like "r3".');
  if (ref !== undefined && !/^ref_\d+$/.test(ref)) throw new Error('ref looks like "ref_12".');

  const read = await readForAgent(args, ctx);

  if (ref !== undefined) {
    const id = resolveRef(read.tabId, ref);
    const at = read.nodes.findIndex((n) => n.backendDOMNodeId === id);
    if (at < 0) throw new Error(`${ref} is no longer on the page. Call read_page or find again.`);
    let end = at + 1;
    while (end < read.nodes.length && read.nodes[end].depth > read.nodes[at].depth) end++;
    // Children are chunked like a region: a ref on a big list must not dump it all.
    const children = read.nodes.slice(at + 1, end);
    const slice = children.slice(offset, offset + MAX_CHUNK);
    const lines = [renderNode(read.tabId, read.nodes[at]), ...slice.map((n) => `  ${renderNode(read.tabId, n)}`)];
    const rest = children.length - (offset + slice.length);
    if (rest > 0) lines.push(`${rest} more: read_page {ref: "${ref}", offset: ${offset + slice.length}}`);
    return finish(read, `${read.scanLine}\n${lines.join("\n")}`, ctx);
  }

  if (region !== undefined) {
    const chunk = renderChunk(read.tabId, findRegion(read.map, region), offset);
    return finish(read, `${read.scanLine}\n${chunk}`, ctx);
  }

  return finish(read, renderMap(read.map, read.scanLine), ctx);
}
