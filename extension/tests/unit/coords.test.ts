// Phase 4, step 4.1. Screenshot pixels -> CSS pixels. Pure.
import { describe, expect, it } from "vitest";
import { assertInViewport, toViewport } from "../../src/cdp/coords";

describe("toViewport", () => {
  it("scale 0.5 maps (640, 360) to (1280, 720)", () => {
    expect(toViewport({ x: 640, y: 360 }, 0.5)).toEqual({ x: 1280, y: 720 });
  });
  it("scale 1 is identity", () => {
    expect(toViewport({ x: 10, y: 20 }, 1)).toEqual({ x: 10, y: 20 });
  });
  it("0, negative, NaN and Infinity throw", () => {
    for (const s of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => toViewport({ x: 1, y: 1 }, s), String(s)).toThrow(/scale/i);
  });
});

describe("assertInViewport", () => {
  it("accepts the edges", () => {
    expect(() => assertInViewport({ x: 0, y: 0 }, 100, 50)).not.toThrow();
    expect(() => assertInViewport({ x: 100, y: 50 }, 100, 50)).not.toThrow();
  });
  it("width + 1 and negatives are outside", () => {
    expect(() => assertInViewport({ x: 101, y: 1 }, 100, 50)).toThrow(/outside/);
    expect(() => assertInViewport({ x: 1, y: -1 }, 100, 50)).toThrow(/outside/);
  });
  it("NaN is outside", () => {
    expect(() => assertInViewport({ x: Number.NaN, y: 1 }, 100, 50)).toThrow(/outside/);
  });
});
