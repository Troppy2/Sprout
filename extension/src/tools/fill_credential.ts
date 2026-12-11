/**
 * fill_credential {tabId, ref, handle, field: "username" | "password"}
 *
 * Result: one line, "Filled password on https://github.com". Never the value.
 * Phase 4, step 4.11. Tests: tests/unit/fill-credential.test.ts.
 *
 * Checks, all in code (the model may be fooled):
 * 1. gate(): act grant on the tab's origin; not halted.
 * 2. targetForRef(ref) (covered? refused); classifyField() must say "password"
 *    for field "password", or the field must be the username input of a
 *    login form (same form as a password field) for field "username".
 * 3. The frame holding the field: its origin must equal the login's origin
 *    (login iframes: the frame counts, not the tab). Refs only name main-frame
 *    nodes today, so a field in another origin's iframe has no ref at all.
 * 4. The form's action, and every formaction in it, must be same-origin as the login.
 * 5. First use of this handle: approve window ("Let agents sign in to <origin> as <username>?").
 * 6. Focus the field, clear it, Input.insertText the value, then drop the variable.
 * 7. Mark the tab "secret filled": the javascript tool (phase 6) refuses on it
 *    until the tab navigates, because a script could read input.value.
 */
import { send } from "../cdp/attach";
import { insertText } from "../cdp/input";
import { onNewPage } from "../cdp/refs";
import { targetForRef } from "../cdp/target";
import { callOn } from "../cdp/world";
import { throwIfAborted } from "../inflight";
import { DEFAULT_CONTEXT, requireSproutTab, type ToolContext } from "../lib/group";
import { ensureVerified } from "../lib/navigation";
import { assertPageAttachable } from "../lib/page";
import { assertUrlAllowed } from "../lib/settings";
import { confirmOrThrow } from "../policy/confirm";
import { readAutoMode } from "../lib/settings";
import { callDeadline } from "../policy/gate";
import { originKey } from "../policy/grants";
import { assertNotHalted } from "../policy/halt";
import { classifyField } from "../security/sensitive";
import { approveLogin, findHandle, resolveForFill } from "../vault/logins";
import { requireString, requireTabId } from "./args";

export const SECRET_FILLED_KEY = "secretFilled";

const CLEAR_FN = `function () { /*sprout:clear*/ if ("value" in this) { this.value = ""; } return true; }`;

async function filledTabs(): Promise<Record<string, true>> {
  const raw = (await chrome.storage.session.get(SECRET_FILLED_KEY))[SECRET_FILLED_KEY];
  return raw && typeof raw === "object" ? (raw as Record<string, true>) : {};
}

async function setFilled(tabId: number, on: boolean): Promise<void> {
  const map = await filledTabs();
  if (on) map[tabId] = true;
  else if (map[tabId]) delete map[tabId];
  else return;
  await chrome.storage.session.set({ [SECRET_FILLED_KEY]: map });
}

/** Phase 6 (javascript tool) refuses on a tab while this is true. */
export async function isSecretFilled(tabId: number): Promise<boolean> {
  return (await filledTabs())[tabId] === true;
}

// A new page (navigation, reload, tab closed) drops the mark.
onNewPage((tabId) => void setFilled(tabId, false).catch(() => {}));

export async function fillCredential(args: unknown, ctx: ToolContext = DEFAULT_CONTEXT): Promise<string> {
  const tabId = requireTabId(args);
  const ref = requireString(args, "ref");
  const handle = requireString(args, "handle");
  const field = requireString(args, "field");
  if (!/^ref_\d+$/.test(ref)) throw new Error('ref looks like "ref_12".');
  if (!/^login_[a-z0-9_]+_\d+$/.test(handle)) throw new Error('handle looks like "login_github_1" (see tabs_context).');
  if (field !== "username" && field !== "password") throw new Error('field is "username" or "password".');

  const tab = await requireSproutTab(tabId, ctx.agentKey);
  assertPageAttachable(tab);
  if (tab.url) {
    await assertUrlAllowed(tab.url);
    await ensureVerified(tabId, tab.url, ctx.agentKey);
  }

  const login = await findHandle(handle);
  if (!login) throw new Error(`No saved login "${handle}". The user adds logins on the Sprout dashboard.`);

  // 2. The right kind of field.
  const target = await targetForRef(tabId, ref);
  const kind = classifyField({ tag: target.tag, inputType: target.inputType, autocomplete: target.autocomplete, name: target.name, id: target.id, label: target.label });
  if (field === "password" && kind !== "password") throw new Error(`Refused: ${ref} is not a password field.`);
  if (field === "username" && (kind !== null || target.tag !== "input" || !target.editable || !target.inForm || !target.formHasPassword)) {
    throw new Error(`Refused: ${ref} is not the username field of a login form.`);
  }

  // 3. The frame's origin, not the tab's.
  const frameOrigin = target.frameOrigin ?? originKey(tab.url ?? "") ?? "";
  if (frameOrigin !== login.origin) {
    throw new Error(`Refused: ${handle} is saved for ${login.origin}, and this field is on ${frameOrigin || "an unknown origin"}.`);
  }

  // 4. Where the form sends it.
  if (target.inForm) {
    for (const action of [target.formAction ?? "", ...(target.formActions ?? [])]) {
      const to = originKey(action);
      if (to !== login.origin) throw new Error(`Refused: this form sends to ${to ?? "an unknown place"}, not ${login.origin}.`);
    }
  }

  // 5. First use asks.
  // Auto mode fills without asking and does not remember an approval the user never gave.
  if (!login.approved && !(await readAutoMode())) {
    await confirmOrThrow("login", { origin: login.origin, detail: login.username }, `signing in to ${login.origin} with a saved login`, ctx.deadline ?? callDeadline());
    await approveLogin(handle);
  }
  await assertNotHalted();
  throwIfAborted(ctx.signal);

  // 6. Fill. The plaintext lives only in this block.
  {
    const secret = await resolveForFill(handle, frameOrigin);
    await send(tabId, "DOM.focus", { backendNodeId: target.backendDOMNodeId });
    await callOn(tabId, target.backendDOMNodeId, CLEAR_FN).catch(() => {});
    await insertText(tabId, field === "password" ? secret.password : secret.username);
  }

  // 7. Scripts may not run on this tab until it navigates (phase 6).
  await setFilled(tabId, true);
  return `Filled ${field} on ${login.origin}`;
}
