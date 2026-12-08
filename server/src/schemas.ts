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

/** Phase 1 only exposes the screenshot action; phase 4 adds click, type, scroll, key. */
export const computerInput = z.object({
  tabId,
  action: z.literal("screenshot").describe("Phase 1 supports only screenshot."),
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
