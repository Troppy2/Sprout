/**
 * Isolated worlds (Page.createIsolatedWorld). Sprout runs its few in-page
 * functions here: element facts for targets, the wait_for observer, and the
 * waiting toast. An isolated world shares the DOM with the page but not its
 * JavaScript globals or prototype patches, so a page cannot lie to these
 * functions by overriding Element.prototype.closest, and cannot see Sprout's
 * variables.
 *
 * One world per (tab, main frame), recreated after a navigation or a detach.
 * `grantUniveralAccess` is CDP's own spelling; do not "fix" it.
 */
import { send } from "./attach";
import { onNewPage } from "./refs";

const WORLD_NAME = "sprout";
const worlds = new Map<number, Promise<number>>();

onNewPage((tabId) => worlds.delete(tabId));
chrome.debugger.onDetach.addListener((source) => {
  if (typeof source.tabId === "number") worlds.delete(source.tabId);
});

async function createWorld(tabId: number): Promise<number> {
  const tree = await send<{ frameTree: { frame: { id: string } } }>(tabId, "Page.getFrameTree");
  const world = await send<{ executionContextId: number }>(tabId, "Page.createIsolatedWorld", {
    frameId: tree.frameTree.frame.id,
    worldName: WORLD_NAME,
    grantUniveralAccess: false,
  });
  return world.executionContextId;
}

/** The execution context id of Sprout's world in the tab's main frame. */
export function worldFor(tabId: number): Promise<number> {
  let w = worlds.get(tabId);
  if (!w) {
    w = createWorld(tabId);
    worlds.set(tabId, w);
    w.catch(() => worlds.delete(tabId));
  }
  return w;
}

export function forgetWorld(tabId: number): void {
  worlds.delete(tabId);
}

const STALE = /context|Cannot find|not found|destroyed/i;

/** Retries once with a fresh world when Chrome says the old context is gone. */
async function inWorld<T>(tabId: number, run: (contextId: number) => Promise<T>): Promise<T> {
  try {
    return await run(await worldFor(tabId));
  } catch (error) {
    if (!STALE.test(error instanceof Error ? error.message : String(error))) throw error;
    forgetWorld(tabId);
    return run(await worldFor(tabId));
  }
}

/** A remote object id for a DOM node, inside Sprout's world. */
export function objectFor(tabId: number, backendNodeId: number): Promise<string> {
  return inWorld(tabId, async (executionContextId) => {
    const { object } = await send<{ object: { objectId?: string } }>(tabId, "DOM.resolveNode", { backendNodeId, executionContextId });
    if (!object?.objectId) throw new Error("Could not find that element on the page.");
    return object.objectId;
  });
}

export interface CallOptions {
  /** Return the remote object id instead of a JSON value. */
  returnObject?: boolean;
}

/** Calls `fn` with `this` = the node, in Sprout's world. Returns the JSON value (or object id). */
export async function callOn<T>(
  tabId: number,
  backendNodeId: number,
  fn: string,
  args: Array<{ objectId?: string; value?: unknown }> = [],
  options: CallOptions = {},
): Promise<T> {
  const objectId = await objectFor(tabId, backendNodeId);
  const res = await send<{ result?: { value?: unknown; objectId?: string }; exceptionDetails?: unknown }>(tabId, "Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: fn,
    arguments: args,
    returnByValue: !options.returnObject,
    awaitPromise: false,
  });
  if (res.exceptionDetails) throw new Error("A Sprout helper failed inside the page.");
  return (options.returnObject ? res.result?.objectId : res.result?.value) as T;
}

/** Evaluates an expression in Sprout's world (the observer and the toast use it). */
export function evaluate<T>(tabId: number, expression: string, options: CallOptions = {}): Promise<T> {
  return inWorld(tabId, async (contextId) => {
    const res = await send<{ result?: { value?: unknown; objectId?: string }; exceptionDetails?: unknown }>(tabId, "Runtime.evaluate", {
      expression,
      contextId,
      returnByValue: !options.returnObject,
      awaitPromise: false,
    });
    if (res.exceptionDetails) throw new Error("A Sprout helper failed inside the page.");
    return (options.returnObject ? res.result?.objectId : res.result?.value) as T;
  });
}
