/**
 * What each agent is doing right now, for the dashboard row ("waiting on
 * <tab title>, 12s"). Memory only. background.ts pushes changes over the
 * dashboard port; the dashboard ticks the seconds itself (no polling).
 */
export interface Waiting {
  tabTitle: string;
  since: number;
}

const waits = new Map<string, Waiting>();
const listeners = new Set<() => void>();

export function setWaiting(agentKey: string, waiting: Waiting | null): void {
  if (waiting) waits.set(agentKey, waiting);
  else if (!waits.delete(agentKey)) return;
  for (const l of listeners) l();
}

export function waitingFor(agentKey: string): Waiting | undefined {
  return waits.get(agentKey);
}

export function onActivity(listener: () => void): void {
  listeners.add(listener);
}
