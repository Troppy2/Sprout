// Phase 3, step 3.10. score() is pure: a small table.
import { beforeAll, describe, expect, it } from "vitest";
import { freshChrome } from "../helpers/setup";

let score: typeof import("../../src/tools/find").score;
beforeAll(async () => {
  freshChrome();
  score = (await import("../../src/tools/find")).score;
});

describe("find score", () => {
  it.each<[string, string, string, number]>([
    ["add seed tray", "button", "Add seed tray", 3],
    ["add seed tray button", "button", "Add seed tray", 4],
    ["seed trays", "button", "Add seed tray", 2],
    ["the search box", "searchbox", "Search", 2],
    ["launch rocket", "button", "Add seed tray", 0],
    ["button", "button", "Add seed tray", 0],
    ["", "button", "Add", 0],
    ["ADD", "button", "add", 1],
  ])("%s vs %s %s -> %i", (q, role, name, expected) => {
    expect(score(q, role, name)).toBe(expected);
  });
});
