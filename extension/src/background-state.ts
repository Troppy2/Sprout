import type { AgentInfo, TransportStatus } from "./transport";

export interface AgentState extends AgentInfo {
  tabCount: number;
}

export interface WorkerState {
  type: "state";
  status: TransportStatus;
  agents: AgentState[];
  hostError?: string;
  allowPrivateHosts: boolean;
}
