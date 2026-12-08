// Phase 3, step 3.7. A table test: one row per case.
import { describe, expect, it } from "vitest";
import { classifyField, type FieldFacts } from "../../src/security/sensitive";

const f = (x: Partial<FieldFacts>): FieldFacts => ({ tag: "input", ...x });

describe("classifyField", () => {
  it.each<[string, Partial<FieldFacts>, string | null]>([
    ["type=password", { inputType: "password" }, "password"],
    ["autocomplete current-password", { autocomplete: "current-password" }, "password"],
    ["autocomplete new-password", { autocomplete: "new-password" }, "password"],
    ["autocomplete section-a billing cc-number", { autocomplete: "section-a billing cc-number" }, "card"],
    ["autocomplete cc-csc", { autocomplete: "CC-CSC" }, "card"],
    ["autocomplete one-time-code", { autocomplete: "one-time-code" }, "one-time-code"],
    ["name otp", { name: "otp" }, "one-time-code"],
    ["label Verification code", { label: "Verification code" }, "one-time-code"],
    ["id 2fa-input", { id: "2fa-input" }, "one-time-code"],
    ["name cvv", { name: "cvv" }, "card"],
    ["label Card number", { label: "Card number" }, "card"],
    ["label Security code", { label: "Security code" }, "card"],
    ["promo code", { label: "Promo code", name: "promo" }, null],
    ["zip code", { label: "Zip code", autocomplete: "postal-code" }, null],
    ["coupon code", { name: "coupon_code" }, null],
    ["email", { inputType: "email", autocomplete: "email", label: "Email" }, null],
    ["name", { name: "full-name", label: "Your name" }, null],
    ["password beats a promo label", { inputType: "PASSWORD", label: "Promo code" }, "password"],
  ])("%s", (_n, facts, expected) => {
    expect(classifyField(f(facts))).toBe(expected);
  });
});
