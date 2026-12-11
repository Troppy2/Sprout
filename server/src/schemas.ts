/**
 * Zod input schemas for every MCP tool. One schema per tool. Tool names mirror
 * Claude in Chrome, see `design/tools.md`.
 *
 * Only the scheme is checked here. Private hosts are the extension's call
 * (`extension/src/lib/url.ts`), because the allow-local switch lives there (BS-C4).
 */
import { z } from "zod";

export const BLOCKED_URL_MESSAGE =
  'Blocked URL. Sprout only opens http: and https: pages, plus "about:blank" for an empty tab. ' +
  "file:, data:, blob:, javascript:, chrome:, devtools: and view-source: are refused.";

function isAllowedUrl(value: string): boolean {
  if (value === "about:blank") return true;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "";
  } catch {
    return false;
  }
}

function isNavigableTarget(value: string): boolean {
  return value === "back" || value === "forward" || isAllowedUrl(value);
}

const tabId = z
  .number()
  .int()
  .min(0)
  .describe("Tab id from tabs_context. Must be a tab in your Sprout group.");

/** No arguments: lists the tabs the agent is allowed to touch. */
export const tabsContextInput = z.object({});

/** Connection probe. The optional message is echoed back with the pong. */
export const pingInput = z.object({
  message: z.string().optional().describe("Optional text to echo back with the pong."),
});

/** Optional URL. Missing means a blank tab. */
export const tabsCreateInput = z.object({
  url: z
    .string()
    .trim()
    .min(1)
    .refine(isAllowedUrl, { message: BLOCKED_URL_MESSAGE })
    .optional()
    .describe('Absolute http: or https: URL. Defaults to "about:blank".'),
});

/** A URL, or "back" / "forward" to walk the tab's history. */
export const navigateInput = z.object({
  tabId,
  url: z
    .string()
    .trim()
    .min(1)
    .refine(isNavigableTarget, { message: `${BLOCKED_URL_MESSAGE} "back" and "forward" are also accepted.` })
    .describe('Absolute http: or https: URL, or "back" / "forward".'),
});

const ref = z.string().regex(/^ref_\d+$/, 'ref looks like "ref_12"');

/** Mirrors extension/src/tools/computer.ts. The extension checks everything again. */
export const COMPUTER_ACTIONS = ["screenshot", "wait", "left_click", "double_click", "right_click", "scroll", "type", "key"] as const;
const CLICKS = new Set(["left_click", "double_click", "right_click"]);

export const computerInput = z
  .object({
    tabId,
    action: z.enum(COMPUTER_ACTIONS).describe("What to do. screenshot and wait only look; the rest act on the page."),
    ref: ref.optional().describe('An element ref from read_page or find, like "ref_12". Preferred over coordinate.'),
    coordinate: z
      // Not z.tuple: its "items": [..] form makes OpenAI clients drop the whole tool (BB-081).
      .array(z.number().min(0))
      .length(2)
      .optional()
      .describe("[x, y] in screenshot image pixels. Use ref when you have one."),
    text: z.string().min(1).max(2000).optional().describe('type: the text. key: keys like "Enter", "ctrl+a" or "Tab Tab Enter".'),
    scroll_direction: z.enum(["up", "down", "left", "right"]).optional(),
    scroll_amount: z.number().int().min(1).max(10).optional().describe("Wheel ticks, 1 to 10 (default 3)."),
    duration: z.number().min(0).max(10).optional().describe("wait only: seconds, 0 to 10 (default 1)."),
  })
  .superRefine((v, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    if (v.ref && v.coordinate) issue("Give exactly one of ref or coordinate.");
    if (CLICKS.has(v.action) && !v.ref && !v.coordinate) issue(`${v.action} needs ref or coordinate.`);
    if ((v.action === "type" || v.action === "key") && !v.text) issue(`${v.action} needs text.`);
    if (v.action !== "type" && v.action !== "key" && v.text !== undefined) issue("text only goes with type or key.");
    if (v.action === "key" && v.coordinate) issue("key takes a ref (or the focused element), not a coordinate.");
    if (v.action === "scroll" && !v.scroll_direction) issue("scroll needs scroll_direction.");
    if (v.action !== "scroll" && (v.scroll_direction || v.scroll_amount !== undefined)) issue("scroll_direction and scroll_amount only go with scroll.");
    if (v.action !== "wait" && v.duration !== undefined) issue("duration only goes with wait.");
    if ((v.action === "screenshot" || v.action === "wait") && (v.ref || v.coordinate)) issue(`${v.action} takes no ref or coordinate.`);
  });

/** Fills a saved login into one field. The model passes a handle, never a secret (strict: no extra keys). */
export const fillCredentialInput = z
  .object({
    tabId,
    handle: z.string().regex(/^login_[a-z0-9_]+_\d+$/, 'handle looks like "login_github_1" (see tabs_context)').describe("A saved login handle from tabs_context."),
    ref: ref.describe("The username or password field, from read_page or find."),
    field: z.enum(["username", "password"]).describe("Which part of the login to fill."),
  })
  .strict();

/** Mirrors extension/src/tools/wait_for.ts parse(). */
export const waitForInput = z
  .object({
    tabId,
    until: z.enum(["text_appears", "text_gone", "ref_changes", "region_changes"]).describe("What to wait for."),
    text: z.string().trim().min(1).max(200).optional().describe("text_appears / text_gone: the visible text."),
    ref: ref.optional().describe("ref_changes: the element to watch."),
    region: z.string().regex(/^r\d+$/, 'region looks like "r3"').optional().describe("Limit to one region of the page map."),
    since: z.string().regex(/^c_\d+$/, 'since is a cursor like "c_12"').optional().describe("The cursor from the last wait_for, so changes in between are not missed."),
    ignore: z.array(ref).max(10).optional().describe("Refs to ignore, such as a clock."),
    timeout_s: z.number().min(1).max(30).optional().describe("Seconds, 1 to 30 (default 20)."),
  })
  .superRefine((v, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    const textMode = v.until === "text_appears" || v.until === "text_gone";
    if (textMode && !v.text) issue(`${v.until} needs text.`);
    if (!textMode && v.text !== undefined) issue("text only goes with text_appears or text_gone.");
    if (v.until === "ref_changes" && !v.ref) issue("ref_changes needs ref.");
    if (v.until !== "ref_changes" && v.ref) issue("ref only goes with ref_changes.");
    if (v.until === "ref_changes" && v.region) issue("region does not go with ref_changes.");
  });

const region = z
  .string()
  .regex(/^r\d+$/, 'region is a page map id like "r3"')
  .describe('A region id from the page map, like "r3".');

/** No region: the page map. region: that region's elements. ref: one element and its children. */
export const readPageInput = z.object({
  tabId,
  region: region.optional(),
  offset: z.number().int().min(0).optional().describe("Start position inside a region or a ref's children, from the previous chunk's \"N more\" line."),
  ref: z
    .string()
    .regex(/^ref_\d+$/, 'ref looks like "ref_12"')
    .optional()
    .describe('An element ref from read_page or find, like "ref_12".'),
});

/** Visible text only, optionally one region. */
export const getPageTextInput = z.object({
  tabId,
  region: region.optional(),
});

/** Plain word match over the page's controls, top 5. */
export const findInput = z.object({
  tabId,
  query: z.string().trim().min(1).max(200).describe('What to look for, in plain words: "add to cart button".'),
});
