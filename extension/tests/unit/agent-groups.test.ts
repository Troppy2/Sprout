import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { freshChrome } from "../helpers/setup";

let fake: FakeChrome;

let tabsCreate: typeof import("../../src/tools/tabs_create").tabsCreate;

let tabsContext: typeof import("../../src/tools/tabs_context").tabsContext;

let group: typeof import("../../src/lib/group");

beforeEach(async () => {
  fake = freshChrome();
  ({ tabsCreate } = await import("../../src/tools/tabs_create"));
  ({ tabsContext } = await import("../../src/tools/tabs_context"));
  group = await import("../../src/lib/group");
});

afterEach(() => vi.unstubAllGlobals());

const opencode = { agentKey: "opencode#1" };
const opencode2 = { agentKey: "opencode#2" };
const codex = { agentKey: "codex#1" };

const titleOf = (groupId: number) => fake.groups.get(groupId)?.title;

describe("one tab group per agent", () => {
  it("first tabs_create from 'opencode' makes group 'Sprout: opencode'", async () => {
    const { groupId } = await tabsCreate({}, opencode);
    expect(titleOf(groupId)).toBe("Sprout: opencode");
    expect(fake.groups.get(groupId)?.color).toBe("green");
  });

  it("a second live 'opencode' client gets 'Sprout: opencode 2'", async () => {
    const a = await tabsCreate({}, opencode);
    const b = await tabsCreate({}, opencode2);
    expect(b.groupId).not.toBe(a.groupId);
    expect(titleOf(b.groupId)).toBe("Sprout: opencode 2");
  });

  it("tabs_context lists only the caller's tabs", async () => {
    const a = await tabsCreate({}, opencode);
    const b = await tabsCreate({}, codex);
    expect((await tabsContext({}, opencode)).map((t) => t.tabId)).toEqual([a.tabId]);
    expect((await tabsContext({}, codex)).map((t) => t.tabId)).toEqual([b.tabId]);
  });

  it("using another agent's tab fails and names the owner", async () => {
    const { tabId } = await tabsCreate({}, opencode);
    await expect(group.requireSproutTab(tabId, codex.agentKey)).rejects.toThrow(/Sprout: opencode/);
    await expect(group.requireSproutTab(tabId, opencode.agentKey)).resolves.toMatchObject({ id: tabId });
  });

  it("a client that left: next 'opencode' adopts its group", async () => {
    const first = await tabsCreate({}, opencode);
    const again = await tabsCreate({}, { agentKey: "opencode#1" });
    expect(again.groupId).toBe(first.groupId);
  });

  it("after storage.session is cleared (extension reload) groups are rediscovered by title", async () => {
    const first = await tabsCreate({}, opencode);
    await fake.chrome.storage.session.remove("agentGroups");
    const again = await tabsCreate({}, opencode);
    expect(again.groupId).toBe(first.groupId);
    expect([...fake.groups.values()].filter((g) => g.title === "Sprout: opencode")).toHaveLength(1);
  });

  it("rediscovery works with no current window (tabGroups.query throws)", async () => {
    const first = await tabsCreate({}, opencode);
    await fake.chrome.storage.session.remove("agentGroups");
    fake.chrome.tabGroups.query.mockRejectedValue(new Error("No current window"));
    const again = await tabsCreate({}, opencode);
    expect(again.groupId).toBe(first.groupId);
    expect([...fake.groups.values()].filter((g) => g.title === "Sprout: opencode")).toHaveLength(1);
  });

  it("names over 24 chars are trimmed", async () => {
    const { groupId } = await tabsCreate({}, { agentKey: "a-very-long-mcp-client-name-indeed#1" });
    expect(titleOf(groupId)!.length).toBeLessThanOrEqual(24);
    expect(titleOf(groupId)!.startsWith("Sprout: a-very")).toBe(true);
  });

  it("parallel creates from two agents each get exactly one group", async () => {
    await Promise.all([tabsCreate({}, opencode), tabsCreate({}, codex), tabsCreate({}, opencode), tabsCreate({}, codex)]);
    const titles = [...fake.groups.values()].map((g) => g.title).sort();
    expect(titles).toEqual(["Sprout: codex", "Sprout: opencode"]);
  });
});
