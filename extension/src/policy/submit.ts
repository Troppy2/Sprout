/**
 * Submit-class actions always need the user (decision 2026-11-14). An "act"
 * grant lets the agent click and type; it never lets it send, buy, delete,
 * post, or submit a form without a confirm in the approve window.
 *
 * This is a heuristic and will miss some (a div styled as a button with no
 * words, an icon-only button). The feature doc says so. The halt and Stop are
 * the backstop.
 *
 * Phase 4, step 4.6. Pure: tests/unit/submit.test.ts is the table.
 */
import type { TargetInfo } from "../cdp/target";
import { parseKeys } from "../cdp/keys";

export const SUBMIT_WORDS = [
  "submit", "send", "post", "publish", "buy", "pay", "purchase", "order", "checkout",
  "place order", "delete", "remove", "confirm", "transfer", "sign up", "subscribe", "share",
];

const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
/** Whole words only: "Postcode" is not "post", "Sender" is not "send". */
const WORDS = new RegExp(`(^|[^\\p{L}\\p{N}])(${SUBMIT_WORDS.map(escape).join("|")})(?=$|[^\\p{L}\\p{N}])`, "iu");

/** Fields where a click means "focus to type", not "send". Their labels do not count. */
function isField(t: TargetInfo): boolean {
  if (t.tag === "textarea" || t.tag === "select") return true;
  if (t.tag !== "input") return false;
  return !["submit", "image", "button", "reset"].includes(t.inputType ?? "");
}

/**
 * True when the target is a submit control:
 *   - <button> with no type or type=submit inside a form, or input type=submit / image
 *   - or its label contains one of SUBMIT_WORDS (whole word, case-insensitive),
 *     unless it is a text field, textarea, select, checkbox or radio.
 */
export function isSubmitLike(target: TargetInfo): boolean {
  if (target.tag === "input" && (target.inputType === "submit" || target.inputType === "image")) return true;
  if (target.tag === "button" && target.inForm && (!target.inputType || target.inputType === "submit")) return true;
  if (isField(target)) return false;
  return WORDS.test(target.label);
}

/** Keys that can move focus (or the active item) to another element mid-sequence. */
const FOCUS_MOVERS = new Set(["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);

/**
 * Pressing Enter in a field inside a form also submits; so does ctrl/meta+Enter
 * in a textarea, and Enter or Space on a submit-like button. Same confirm.
 * `combo` may be a sequence ("Tab Enter"): any submitting press counts.
 *
 * Fail closed (SEC-072): `target` is only known until a focus-moving key. After
 * Tab, an arrow, Home, End or Page Up/Down, focus may sit on a submit button,
 * so any later Enter or Space asks. No focused element, or a key string that
 * cannot be parsed, also asks for Enter/Space (or at all, when unparsable).
 */
export function isSubmitKey(combo: string, target: TargetInfo | null): boolean {
  let presses;
  try {
    presses = parseKeys(combo);
  } catch {
    return true;
  }
  let known = target !== null;
  for (const p of presses) {
    const activates = p.key === "Enter" || p.key === " ";
    if (activates && !known) return true;
    if (activates && target) {
      if (p.key === "Enter") {
        if (target.tag === "textarea") {
          if ((p.modifiers & (2 | 4)) !== 0 && target.inForm) return true;
        } else if (isField(target)) {
          if (target.inForm && target.editable !== false) return true;
        } else if (isSubmitLike(target)) return true;
      } else if (!isField(target) && isSubmitLike(target)) return true;
    }
    if (FOCUS_MOVERS.has(p.key)) known = false;
  }
  return false;
}
