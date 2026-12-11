/**
 * Is this message or port from one of Sprout's own extension pages?
 *
 * The id must be ours. The action popup has no `sender.tab`; the dashboard tab
 * and the approve popup window are extension pages in tabs, so they do carry
 * `sender.tab`, and then the sender URL must be on our own extension origin.
 * Sprout has no content scripts, and web pages cannot message the extension
 * (no externally_connectable), so a web-tab sender is always refused.
 */
export function isOwnPage(sender: chrome.runtime.MessageSender | undefined): boolean {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  if (!sender.tab) return true;
  return typeof sender.url === "string" && sender.url.startsWith(`chrome-extension://${chrome.runtime.id}/`);
}
