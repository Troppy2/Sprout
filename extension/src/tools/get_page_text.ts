/**
 * get_page_text {tabId, region?}: the page's VISIBLE text, capped and wrapped.
 *
 * Not document.body.innerText: innerText drops display:none but keeps
 * opacity 0, off-screen, tiny-font, and same-color text, which is where
 * injections hide. Uses the DOM snapshot from security/hidden.ts and returns
 * only visible runs. With `region`, only the text inside that region of the
 * page map. Same scan, redaction, wrap, and markRead as read_page (tools/reading.ts).
 */
import { DEFAULT_CONTEXT, type ToolContext } from "../lib/group";
import { optionalString } from "./args";
import { findRegion, finish, readForAgent, runsInRegion } from "./reading";

export async function getPageText(args: unknown, ctx: ToolContext = DEFAULT_CONTEXT): Promise<string> {
  const region = optionalString(args, "region");
  if (region !== undefined && !/^r\d+$/.test(region)) throw new Error('region looks like "r3".');
  const read = await readForAgent(args, ctx);

  let text = read.facts.visible;
  if (region !== undefined) {
    const r = findRegion(read.map, region);
    text = runsInRegion(read.facts, r, read.map.regions)
      .map((run) => run.text)
      .join("\n");
  }
  const title = read.map.title ? `Page: ${JSON.stringify(read.map.title)} ` : "";
  return finish(read, `${title}(${read.scanLine})\n${text || "(no visible text)"}`, ctx);
}
