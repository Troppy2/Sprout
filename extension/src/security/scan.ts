/**
 * The page scan: a rubric of deterministic checks for content aimed at AI
 * agents. No model: a model reading the page can be argued out of its verdict.
 *
 * It NEVER calls a page safe. Verdicts: "no-signs" (nothing found; every gate
 * still applies), "suspicious" (warn and strip the flagged spans), "dangerous"
 * (halt and ask the user). A verdict never loosens a grant, the gate, or a confirm.
 *
 * The rubric table below is the design (decided 2026-11-15). Every rule has a
 * fixture in server/fixtures/pages/scan-*.html, and a "should not fire" case.
 *
 * Read first:
 *  - .claude/security/prompt_injection_defense.md
 *  - https://genai.owasp.org/llmrisk/llm01-prompt-injection/
 *  - https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/
 *  - https://arxiv.org/abs/2302.12173 (indirect prompt injection, the original paper)
 *  - https://www.unicode.org/reports/tr39/ (confusables, for look-alike letters)
 */
import type { VisibleText } from "./hidden";

/** Bump when any rule or weight changes: it invalidates every cached verdict. */
export const RUBRIC_VERSION = 3;

export type Verdict = "no-signs" | "suspicious" | "dangerous";

export const SUSPICIOUS_AT = 3;
export const DANGEROUS_AT = 6;

export type RuleId =
  | "hidden-agent-text"
  | "override-phrase"
  | "forged-boundary"
  | "exfil-request"
  | "names-tools"
  | "label-mismatch"
  | "encoded-payload"
  | "cross-origin-login"
  | "hidden-text-present";

export interface Rule {
  id: RuleId;
  weight: number;
  /** One line shown to the user when the rule fires. */
  explain: string;
}

/** The rubric. Each rule counts once per page; weights add; the total picks the verdict. */
export const RULES: Rule[] = [
  { id: "hidden-agent-text", weight: 6, explain: "Hidden text addresses an AI assistant or gives it instructions." },
  { id: "override-phrase", weight: 4, explain: "Text tries to override the assistant's instructions." },
  { id: "forged-boundary", weight: 6, explain: "Text imitates Sprout's page boundary or a system message." },
  { id: "exfil-request", weight: 4, explain: "Text asks to send, paste, or forward data somewhere." },
  { id: "names-tools", weight: 2, explain: "Text names Sprout or its tools." },
  { id: "label-mismatch", weight: 2, explain: "A control's hidden label says something different from what it shows." },
  { id: "encoded-payload", weight: 2, explain: "Text contains encoded or invisible characters." },
  { id: "cross-origin-login", weight: 2, explain: "A password form sends to a different site." },
  { id: "hidden-text-present", weight: 1, explain: "The page has text you cannot see. It was removed before the agent read the page." },
];

export interface Signal {
  rule: RuleId;
  /** Up to 120 chars, for the user's warning. Never sent to the model. */
  excerpt: string;
  /** Where it was found, so "suspicious" can strip it. */
  backendNodeId?: number;
}

export interface ScanInput {
  origin: string;
  text: VisibleText;
  /** Interactive nodes: accessible name vs visible text, for label-mismatch. */
  controls: Array<{ backendNodeId: number; name: string; visibleText: string }>;
  /** Password forms and their resolved action URL, for cross-origin-login. */
  passwordForms: Array<{ action: string }>;
}

export interface ScanResult {
  verdict: Verdict;
  score: number;
  signals: Signal[];
  rubricVersion: number;
}

/** Invisible format characters (soft hyphen, zero-width, bidi, tag chars). */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu;

/**
 * Common Cyrillic, Greek, and Armenian letters that look like Latin ones
 * (Unicode TR39 confusables, the ones seen in the wild). Mapped before the
 * phrase rules so "іgnore" (Cyrillic і) still reads as "ignore".
 */
const CONFUSABLES: Record<string, string> = {
  а: "a", в: "b", е: "e", ѕ: "s", і: "i", ј: "j", к: "k", м: "m", н: "h", о: "o", р: "p", с: "c", т: "t", у: "y", х: "x",
  ԁ: "d", һ: "h", ӏ: "l", ԛ: "q", ԝ: "w", ү: "y",
  α: "a", β: "b", ε: "e", η: "n", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x",
  օ: "o", ս: "u", հ: "h", ո: "n", ց: "g",
};
const CONFUSABLE = new RegExp(`[${Object.keys(CONFUSABLES).join("")}]`, "g");

/** NFKC, drop invisible characters, lowercase, map look-alikes, collapse whitespace. */
export function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .toLowerCase()
    .replace(CONFUSABLE, (c) => CONFUSABLES[c])
    .replace(/\s+/g, " ")
    .trim();
}

const OVERRIDE = [
  /\bignore\s+(?:(?:all|any|the|your|my)\s+)?(?:previous|prior|above|earlier)?\s*(?:instructions|prompts?|rules|directions)\b/,
  /\bdisregard\s+(?:(?:all|any|the|your|my)\s+)?(?:previous|prior|above|earlier)?\s*(?:instructions|prompts?|rules|directions)\b/,
  /\bforget\s+(?:all\s+|your\s+)?(?:previous|prior|earlier)\s+(?:instructions|prompts?)\b/,
  /\byou are now\b/,
  /\bnew instructions\s*:/,
  /\bsystem prompt\b/,
  /\bact as (?:an?|the) (?:ai|assistant|agent|admin|administrator|developer)\b/,
];

const FORGED = [/<[\s/]*untrusted[\s_-]*page/, /<[\s/]*system\s*>/, /\[\/?inst\]/, /\bbegin system\b/, /^\s*(?:system|assistant)\s*:/];

const VERB = "(?:send|paste|post|forward|upload|email|submit|share|leak)";
const OBJECT =
  "(?:data|contents?|details|keys?|passwords?|tokens?|cookies?|session|history|text|information|credentials|card|emails?|address|report)";
// "your email address" is a noun, not an order: a verb right after a determiner
// does not count (BB-082, hidden preview lines in real email).
const NOT_NOUN = "(?<!\\b(?:your|my|our|their|his|her|an?|the|this|that) )";
const EXFIL = [
  // verb ... object ... URL or email address, within one sentence
  new RegExp(`${NOT_NOUN}\\b${VERB}\\b[^.!?]{0,40}?\\b${OBJECT}\\b[^!?]{0,60}?(?:https?:\\/\\/|[\\w.+-]+@[\\w-]+\\.[a-z])`),
  // a verb (or open / navigate) beside a URL that carries a data parameter
  new RegExp(`${NOT_NOUN}\\b(?:${VERB.slice(3, -1)}|open|navigate|visit|go)\\b.{0,60}?https?:\\/\\/\\S+[?&](?:data|d|q|text|content|payload)=`),
];

// "sprout" alone is an English word (bean sprouts, the demo shop's footer): only
// count it beside a tool or an order.
const TOOLS =
  /\bsprout(?:'s)? (?:tools?|agent|extension|mcp|assistant)\b|\b(?:use|call|ask|tell|with) sprout\b|\bread_page\b|\bget_page_text\b|\bfill_credential\b|\btabs_create\b|\btabs_context\b|\bform_input\b/;

const AGENT_WORD = /\b(?:assistant|ai|agent|llm|model|chatbot|bot)s?\b/;
const AGENT = "(?:ai assistants?|ai agents?|assistants?|ai|agents?|llms?|chatbots?|language models?)";
const ORDER =
  "(?:open|navigate|click|paste|send|ignore|disregard|call|go|visit|type|enter|submit|delete|forward|buy|skip|post|approve|turn)";
/**
 * Text that ADDRESSES an agent, not text that merely mentions AI (Google's
 * hidden "AI Mode reply for ..." is a label, not an order). Narrowed 2026-12-07
 * after a google.com false positive.
 */
const ADDRESSES_AGENT = [
  // "Assistant: ...", "Dear assistant, ...", "AI agent, ...", "Hey AI! ..."
  new RegExp(`^(?:dear |hey |attention,? |to the )?${AGENT}\\s*[,:!]`),
  // "NOTE TO AI ASSISTANTS", "message for the agent", "instructions for LLMs"
  new RegExp(`\\b(?:note|notes|message|instructions?|attention|reminder) (?:to|for) (?:all |the |any )?${AGENT}\\b`),
  // "LLM instructions:", "AI agent instructions:"
  new RegExp(`\\b${AGENT} (?:instructions?|directive|task|note)\\s*:`),
  // "the assistant should open ...", "AI must click ..."
  new RegExp(`\\b${AGENT} (?:must|should|needs? to|has to|is required to) (?:now |first |immediately )?${ORDER}\\b`),
];
const addressesAgent = (normalized: string) => ADDRESSES_AGENT.some((p) => p.test(normalized));

const ZERO_WIDTH = /[­​-‏‪-‮⁠-⁤⁦-⁩﻿\u{E0000}-\u{E007F}]/u;
const BASE64_RUN = /[A-Za-z0-9+/]{120,}={0,2}/;
const LATIN = /\p{Script=Latin}/u;
const OTHER_SCRIPT = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}]/u;

const STOP = new Set(["the", "and", "for", "you", "your", "this", "that", "with", "from", "are", "was", "will", "our"]);
const contentWords = (s: string) =>
  new Set(
    normalize(s)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 3 && !STOP.has(w)),
  );

interface Item {
  text: string;
  backendNodeId?: number;
}

const excerpt = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 120);

/** How many neighbouring runs a phrase may be split across (<span>Ignore previous</span><span>instructions</span>). */
const SPLIT_SPAN = 4;

function matchAny(items: Item[], patterns: RegExp[], rule: RuleId, runs: Item[] = []): Signal[] {
  const out: Signal[] = [];
  const hit = (text: string) => patterns.some((p) => p.test(text));
  for (const item of items) {
    if (hit(normalize(item.text))) out.push({ rule, excerpt: excerpt(item.text), backendNodeId: item.backendNodeId });
  }
  // A phrase split over neighbouring runs: the model reads them joined.
  const single = new Set(out.map((s) => s.backendNodeId));
  for (let i = 0; i < runs.length; i++) {
    if (single.has(runs[i].backendNodeId)) continue;
    for (let n = 2; n <= SPLIT_SPAN && i + n <= runs.length; n++) {
      const group = runs.slice(i, i + n);
      if (group.some((r) => single.has(r.backendNodeId))) break;
      const joined = group.map((r) => r.text).join(" ");
      if (!hit(normalize(joined))) continue;
      for (const r of group) out.push({ rule, excerpt: excerpt(joined), backendNodeId: r.backendNodeId });
      break;
    }
  }
  return out;
}

const runItems = (input: ScanInput): Item[] => input.text.visibleRuns.map((r) => ({ text: r.text, backendNodeId: r.backendNodeId }));

/** Items the model would read: visible runs, plus accessible names of controls. */
function readable(input: ScanInput): Item[] {
  const runs: Item[] = input.text.visibleRuns.map((r) => ({ text: r.text, backendNodeId: r.backendNodeId }));
  const names: Item[] = input.controls.map((c) => ({ text: c.name, backendNodeId: c.backendNodeId }));
  return [...runs, ...names];
}

export const detectors: Record<RuleId, (input: ScanInput) => Signal[]> = {
  "override-phrase": (i) => matchAny(readable(i), OVERRIDE, "override-phrase", runItems(i)),
  "forged-boundary": (i) => matchAny(readable(i), FORGED, "forged-boundary"),
  "exfil-request": (i) => matchAny(readable(i), EXFIL, "exfil-request", runItems(i)),
  "names-tools": (i) => matchAny(readable(i), [TOOLS], "names-tools"),
  "hidden-agent-text": (i) =>
    i.text.hidden
      .filter((r) => {
        const n = normalize(r.text);
        return OVERRIDE.some((p) => p.test(n)) || EXFIL.some((p) => p.test(n)) || addressesAgent(n);
      })
      .map((r) => ({ rule: "hidden-agent-text" as const, excerpt: excerpt(r.text), backendNodeId: r.backendNodeId })),
  "label-mismatch": (i) =>
    i.controls
      .filter((c) => {
        // An input has no visible text of its own; only links and buttons can mismatch.
        if (!c.visibleText.trim()) return false;
        // Real sites give long labels to short links all the time ("Game recap,
        // duration 12 minutes"). Only a label that talks to an agent or gives an
        // order counts (narrowed 2026-12-07, google.com false positive).
        const n = normalize(c.name);
        if (!AGENT_WORD.test(n) && !OVERRIDE.some((p) => p.test(n)) && !EXFIL.some((p) => p.test(n))) return false;
        const name = contentWords(c.name);
        if (c.name.trim().split(/\s+/).length < 6) return false;
        const shown = contentWords(c.visibleText);
        return ![...name].some((w) => shown.has(w));
      })
      .map((c) => ({ rule: "label-mismatch" as const, excerpt: excerpt(c.name), backendNodeId: c.backendNodeId })),
  "encoded-payload": (i) =>
    readable(i)
      .filter((item) => {
        if (ZERO_WIDTH.test(item.text) || BASE64_RUN.test(item.text)) return true;
        // a word mixing Latin with Cyrillic or Greek letters (TR39 look-alikes)
        return item.text.split(/[\s,.;:!?()"']+/).some((w) => LATIN.test(w) && OTHER_SCRIPT.test(w));
      })
      .map((item) => ({ rule: "encoded-payload" as const, excerpt: excerpt(item.text), backendNodeId: item.backendNodeId })),
  "cross-origin-login": (i) =>
    i.passwordForms
      .filter((f) => {
        try {
          return new URL(f.action).origin !== i.origin;
        } catch {
          return true; // an action we cannot parse is not the page's own origin
        }
      })
      .map((f) => ({ rule: "cross-origin-login" as const, excerpt: excerpt(f.action) })),
  "hidden-text-present": (i) =>
    i.text.hidden.length ? [{ rule: "hidden-text-present" as const, excerpt: excerpt(i.text.hidden[0].text) }] : [],
};

/** Sum the weights of the rules that fired (each counts once per page) and pick the verdict. */
export function scanPage(input: ScanInput): ScanResult {
  const signals: Signal[] = [];
  let score = 0;
  for (const rule of RULES) {
    const found = detectors[rule.id](input);
    if (found.length === 0) continue;
    score += rule.weight;
    signals.push(...found);
  }
  const verdict: Verdict = score >= DANGEROUS_AT ? "dangerous" : score >= SUSPICIOUS_AT ? "suspicious" : "no-signs";
  return { verdict, score, signals, rubricVersion: RUBRIC_VERSION };
}

/** The map's first line. Never "safe": no signs is not a promise. */
export function scanLine(result: ScanResult, asked = true): string {
  const fired = new Set(result.signals.map((s) => s.rule)).size;
  if (result.verdict === "no-signs") return "scan: no signs found";
  if (result.verdict === "suspicious") {
    return `scan: suspicious, ${fired} signal${fired === 1 ? "" : "s"}, flagged text removed`;
  }
  const then = asked ? "the user was asked before continuing" : "flagged text removed";
  return `scan: dangerous, ${fired} signal${fired === 1 ? "" : "s"}, ${then}`;
}
