/**
 * Sensitive-action re-confirm (decided 2026-11-15): when the agent types text
 * or navigates to a URL that it got FROM page content, ask the user first.
 * An injected page usually wants the agent to carry something from the page
 * (an address, a URL, an email) into an action.
 *
 * Known to be noisy (copying a search result's title into a search box asks
 * too). Tune the thresholds from real use; never loosen it for "dangerous" pages.
 *
 * Phase 4, step 4.10. Tests: tests/unit/echo.test.ts.
 */

/** Strings shorter than this are ignored (too common to mean anything). */
export const MIN_ECHO_CHARS = 12;
/** Per agent, keep at most this many remembered strings (oldest dropped). */
export const MAX_REMEMBERED = 300;
/** Longest string kept (a huge token is cut, the start still matches). */
const MAX_STRING = 200;

export const ECHO_PREFIX = "echo:";

interface Remembered {
  /** Lowercased candidate string. */
  s: string;
  origin: string;
}

const keyFor = (agentKey: string) => `${ECHO_PREFIX}${agentKey}`;

const URL_RE = /\bhttps?:\/\/[^\s"'<>`]+/gi;
const EMAIL_RE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu;
/** Sprout's own markup in a result: envelope attributes and refs are not page strings. */
const OWN = /<\/?untrusted-page[^>]*>|\borigin="[^"]*"|\bref_\d+\b|\bc_\d+\b/g;

/** Pure: candidate strings in page text, lowercased, deduplicated, in order. */
export function candidates(pageText: string): string[] {
  const text = pageText.replace(OWN, " ");
  const found: string[] = [];
  const push = (raw: string) => {
    const s = raw.replace(/[.,;:!?)\]}]+$/, "").toLowerCase().slice(0, MAX_STRING);
    if (s.length >= MIN_ECHO_CHARS && !found.includes(s)) found.push(s);
  };
  for (const m of text.match(URL_RE) ?? []) push(m);
  for (const m of text.match(EMAIL_RE) ?? []) push(m);
  for (const token of text.split(/\s+/)) {
    // Quotes from the page map ("Add one") are not part of the token.
    push(token.replace(/^["'(\[{<]+|["')\]}>]+$/g, ""));
  }
  return found;
}

async function read(agentKey: string): Promise<Remembered[]> {
  const raw = (await chrome.storage.session.get(keyFor(agentKey)))[keyFor(agentKey)];
  return Array.isArray(raw) ? raw.filter((r): r is Remembered => typeof r?.s === "string" && typeof r?.origin === "string") : [];
}

/**
 * After read_page / get_page_text / find (and any result carrying page text):
 * pull URLs, email addresses, and any token run of MIN_ECHO_CHARS+ without
 * spaces. Stored per agent in chrome.storage.session.
 */
export async function rememberPageStrings(agentKey: string, origin: string, pageText: string): Promise<void> {
  const fresh = candidates(pageText);
  if (fresh.length === 0) return;
  const kept = (await read(agentKey)).filter((r) => !fresh.includes(r.s));
  const next = [...kept, ...fresh.map((s) => ({ s, origin }))].slice(-MAX_REMEMBERED);
  await chrome.storage.session.set({ [keyFor(agentKey)]: next });
}

/**
 * Before `type` and before `navigate`: does `value` contain a remembered
 * string? Returns { origin, excerpt } of the first match for the confirm
 * window, or null. Case-insensitive, after trimming.
 */
export async function echoedFrom(agentKey: string, value: string): Promise<{ origin: string; excerpt: string } | null> {
  const v = value.trim().toLowerCase();
  if (v.length < MIN_ECHO_CHARS) return null;
  // Longest first, so a whole URL wins over a token inside it.
  const list = (await read(agentKey)).sort((a, b) => b.s.length - a.s.length);
  const hit = list.find((r) => v.includes(r.s));
  return hit ? { origin: hit.origin, excerpt: hit.s } : null;
}
