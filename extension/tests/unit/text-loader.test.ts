import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs build helper, no types
import { hostTokens, textLoader } from "../../tools/text-loader.mjs";

describe("build text loader (?inline css, ?raw svg)", () => {
  it("rewrites the tokens :root to :host so the shadow root gets the variables", () => {
    const out = hostTokens(":root {\n  --a: #fff;\n}\n", ".pill { color: var(--a); }");
    expect(out).toContain(":host {\n  --a: #fff;");
    expect(out).not.toContain(":root");
    expect(out.indexOf(":host")).toBeLessThan(out.indexOf(".pill"));
  });

  it("is an esbuild plugin that filters ?inline and ?raw imports", () => {
    const filters: RegExp[] = [];
    textLoader({ tokensPath: "styles/tokens.css" }).setup({
      onResolve: (o: { filter: RegExp }) => filters.push(o.filter),
      onLoad: () => undefined,
    });
    expect(filters.some((f) => f.test("./toast.css?inline"))).toBe(true);
    expect(filters.some((f) => f.test("../../icons/sprout.svg?raw"))).toBe(true);
    expect(filters.some((f) => f.test("./toast.css"))).toBe(false);
  });
});
