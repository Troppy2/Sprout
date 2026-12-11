// Phase 4, step 4.6. The confirm window answers by message, from Sprout's own pages only.
import { beforeEach, describe, expect, it } from "vitest";
import type { FakeChrome } from "../helpers/fake-chrome";
import { freshChrome } from "../helpers/setup";

let fake: FakeChrome;
let confirm: typeof import("../../src/policy/confirm");

beforeEach(async () => {
  fake = freshChrome();
  confirm = await import("../../src/policy/confirm");
});

const lastId = () => new URLSearchParams([...fake.openWindows.values()].pop()!.split("?")[1]).get("id")!;
const say = (message: unknown, sender: Record<string, unknown> = { id: fake.chrome.runtime.id }) =>
  fake.chrome.runtime.onMessage.emit(message, sender, () => {});
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

describe("askUser", () => {
  it("resolves allow on the matching answer and closes the window", async () => {
    const p = confirm.askUser("submit", { origin: "https://a.example", detail: "Subscribe" }, Date.now() + 1000);
    await tick();
    say({ type: "sprout-confirm-answer", id: lastId(), allow: true });
    expect(await p).toBe("allow");
  });

  it("closing the window is deny", async () => {
    const p = confirm.askUser("submit", { origin: "https://a.example" }, Date.now() + 1000);
    await tick();
    const [id] = [...fake.openWindows.keys()];
    await fake.chrome.windows.remove(id);
    expect(await p).toBe("deny");
  });

  it("times out and closes its window", async () => {
    const p = confirm.askUser("submit", { origin: "https://a.example" }, Date.now() + 30);
    expect(await p).toBe("timeout");
    expect(fake.openWindows.size).toBe(0);
  });

  it("ignores a web page (sender.tab) and a wrong id", async () => {
    const p = confirm.askUser("submit", { origin: "https://a.example" }, Date.now() + 80);
    await tick();
    say({ type: "sprout-confirm-answer", id: lastId(), allow: true }, { id: fake.chrome.runtime.id, tab: { id: 3 } });
    say({ type: "sprout-confirm-answer", id: "nope-nope-nope", allow: true });
    say({ type: "sprout-confirm-answer", id: lastId(), allow: true }, { id: "another-extension" });
    expect(await p).toBe("timeout");
  });

  it("each prompt gets an unguessable id", async () => {
    void confirm.askUser("submit", { origin: "https://a.example" }, Date.now() + 30);
    await tick(1);
    expect(lastId()).toMatch(/^[a-f0-9-]{36}$/);
  });
});

describe("askUser: the real approve window is a tab", () => {
  it("accepts an answer from the approve page even though sender.tab is set", async () => {
    const p = confirm.askUser("submit", { origin: "https://a.example" }, Date.now() + 500);
    await tick();
    const id = fake.chrome.runtime.id;
    say({ type: "sprout-confirm-answer", id: lastId(), allow: true }, { id, tab: { id: 12 }, url: `chrome-extension://${id}/approve/approve.html` });
    expect(await p).toBe("allow");
  });
});
