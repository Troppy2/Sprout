/**
 * The tool registry. One tool, one file. Adding a tool means adding one import
 * and one map entry here, plus a schema in `server/src/schemas.ts`.
 */
import type { ToolContext } from "../lib/group";
import { computer } from "./computer";
import { fillCredential } from "./fill_credential";
import { find } from "./find";
import { getPageText } from "./get_page_text";
import { navigate } from "./navigate";
import { ping } from "./ping";
import { readPage } from "./read_page";
import { tabsContext } from "./tabs_context";
import { tabsCreate } from "./tabs_create";
import { waitFor } from "./wait_for";

export type ToolHandler = (args: unknown, ctx: ToolContext) => Promise<unknown> | unknown;

const tools = new Map<string, ToolHandler>([
  ["ping", ping],
  ["tabs_context", tabsContext],
  ["tabs_create", tabsCreate],
  ["navigate", navigate],
  ["computer", computer],
  ["read_page", readPage],
  ["get_page_text", getPageText],
  ["find", find],
  ["fill_credential", fillCredential],
  ["wait_for", waitFor],
]);

export function getToolHandler(name: string): ToolHandler | undefined {
  return tools.get(name);
}
