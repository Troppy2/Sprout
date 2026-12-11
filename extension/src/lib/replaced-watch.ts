/**
 * Worker-only side effect (BB-079): records Chrome's tab swaps. Registered at
 * load, so a worker woken by the event still records it. Imported by
 * background.ts; kept apart from lib/replaced.ts so extension pages that import
 * lib/group.ts do not register it.
 */
import { noteReplaced } from "./replaced";

chrome.tabs.onReplaced.addListener((added, removed) => noteReplaced(added, removed));
