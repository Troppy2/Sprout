/**
 * One classifier for "this field holds a secret". Used by: read_page and
 * get_page_text redaction, the halt before typing, screenshot blur, and
 * fill_credential. One function, so they can never disagree.
 *
 * Read first:
 *  - https://html.spec.whatwg.org/multipage/form-control-infrastructure.html#autofill
 *    (autocomplete tokens: current-password, new-password, one-time-code, cc-*)
 *  - https://developer.mozilla.org/en-US/docs/Web/HTML/Element/input/password
 */

export type SensitiveKind = "password" | "one-time-code" | "card";

export interface FieldFacts {
  /** Lowercase tag: "input", "textarea", ... */
  tag: string;
  /** Lowercase type attribute. */
  inputType?: string;
  /** Raw attribute; may hold several tokens: "section-x billing cc-number". */
  autocomplete?: string;
  name?: string;
  id?: string;
  /** The accessible name (label), if known. */
  label?: string;
}

/** Replaces a sensitive value everywhere the model could see it. */
export const HIDDEN_VALUE = "[hidden]";

/**
 * First match wins:
 * 1. inputType "password" -> "password".
 * 2. Any autocomplete token: current-password / new-password -> "password";
 *    one-time-code -> "one-time-code"; starts with "cc-" -> "card".
 * 3. Heuristic on name / id / label (lowercased):
 *    /otp|one.?time|2fa|verification.?code/ -> "one-time-code";
 *    /card.?number|cc.?num|cvv|cvc|security.?code/ -> "card".
 *    Do NOT match a plain "code" (promo codes, zip codes).
 * Anything else -> null. Unit test every row, including the false positives.
 */
export function classifyField(facts: FieldFacts): SensitiveKind | null {
  // 1. The type attribute is the strongest signal.
  if (facts.inputType?.toLowerCase() === "password") return "password";

  // 2. Autocomplete tokens (the spec allows several, space separated).
  for (const token of (facts.autocomplete ?? "").toLowerCase().split(/\s+/)) {
    if (token === "current-password" || token === "new-password") return "password";
    if (token === "one-time-code") return "one-time-code";
    if (token.startsWith("cc-")) return "card";
  }

  // 3. Heuristic on name / id / label. Never a bare "code" (promo, zip, coupon).
  const words = [facts.name, facts.id, facts.label].filter(Boolean).join(" ").toLowerCase();
  if (/otp|one.?time|2fa|verification.?code/.test(words)) return "one-time-code";
  if (/card.?number|cc.?num|cvv|cvc|security.?code/.test(words)) return "card";
  return null;
}
