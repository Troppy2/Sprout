import { beforeEach, describe, expect, it } from "vitest";
import { freshChrome } from "../helpers/setup";

describe("isOwnPage (BB: extension pages in tabs carry sender.tab)", () => {
  let isOwnPage: (s: chrome.runtime.MessageSender | undefined) => boolean;
  let id: string;
  beforeEach(async () => {
    const fake = freshChrome();
    id = fake.chrome.runtime.id;
    ({ isOwnPage } = await import("../../src/lib/own-page"));
  });

  it("accepts the action popup (no tab)", () => {
    expect(isOwnPage({ id, url: `chrome-extension://${id}/popup/popup.html` })).toBe(true);
  });
  it("accepts the dashboard tab and the approve popup window (tab set, own url)", () => {
    expect(isOwnPage({ id, tab: { id: 4 } as chrome.tabs.Tab, url: `chrome-extension://${id}/dashboard/dashboard.html` })).toBe(true);
    expect(isOwnPage({ id, tab: { id: 9 } as chrome.tabs.Tab, url: `chrome-extension://${id}/approve/approve.html?need=submit` })).toBe(true);
  });
  it("rejects a sender in a web tab, another extension, or a look-alike url", () => {
    expect(isOwnPage({ id, tab: { id: 4 } as chrome.tabs.Tab, url: "https://evil.example/" })).toBe(false);
    expect(isOwnPage({ id, tab: { id: 4 } as chrome.tabs.Tab })).toBe(false);
    expect(isOwnPage({ id: "other", url: "chrome-extension://other/x.html" })).toBe(false);
    expect(isOwnPage({ id, tab: { id: 4 } as chrome.tabs.Tab, url: `chrome-extension://${id}.evil.example/` })).toBe(false);
    expect(isOwnPage(undefined)).toBe(false);
  });
});
