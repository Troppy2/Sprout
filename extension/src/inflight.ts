/**
 * Every tool call in flight, keyed by (clientId, requestId): two agents can
 * use the same requestId. Stop (stop.ts) rejects them all at once, so a call
 * that is waiting (a confirm window, wait_for, computer wait) returns paused
 * immediately instead of finishing its work. Phase 4, step 4.7.
 */

interface Call {
  reject: (error: Error) => void;
  controller: AbortController;
}

const calls = new Map<string, Call>();

/**
 * Runs `run` raced against a rejecter Stop can fire. The handler gets an
 * AbortSignal so long waits can also stop their own timers and observers.
 */
export function runTracked<T>(clientId: number, requestId: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const key = `${clientId}:${requestId}`;
  const controller = new AbortController();
  let reject!: (error: Error) => void;
  const stopped = new Promise<never>((_, r) => (reject = r));
  calls.set(key, { reject, controller });
  const work = Promise.resolve().then(() => run(controller.signal));
  // A rejection that loses the race must not surface as unhandled.
  work.catch(() => {});
  return Promise.race([work, stopped]).finally(() => {
    if (calls.get(key)?.controller === controller) calls.delete(key);
  });
}

/** Aborts and rejects every in-flight call. Returns how many there were. */
export function abortAll(message: string): number {
  const all = [...calls.values()];
  calls.clear();
  for (const call of all) {
    try {
      call.controller.abort(new Error(message));
    } catch {}
    call.reject(new Error(message));
  }
  return all.length;
}

export function inFlightCount(): number {
  return calls.size;
}

/** Throws the abort reason when Stop has fired for this call. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason));
}
