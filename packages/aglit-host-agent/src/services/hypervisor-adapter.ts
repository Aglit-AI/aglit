import type {
  HostAgentSnapshotResult,
  HostAgentWorkspaceDefinition,
  HostAgentWorkspaceStatus,
  WorkspaceHostCapabilities,
} from '@aglit-ai/types';

export interface HypervisorAdapter {
  getCapabilities(): Promise<WorkspaceHostCapabilities>;
  createWorkspace(definition: HostAgentWorkspaceDefinition): Promise<HostAgentWorkspaceStatus>;
  startWorkspace(workspaceId: string): Promise<HostAgentWorkspaceStatus>;
  stopWorkspace(workspaceId: string): Promise<HostAgentWorkspaceStatus>;
  suspendWorkspace(workspaceId: string): Promise<HostAgentWorkspaceStatus>;
  deleteWorkspace(workspaceId: string): Promise<void>;
  getWorkspaceStatus(workspaceId: string): Promise<HostAgentWorkspaceStatus>;
  snapshotWorkspace(workspaceId: string): Promise<HostAgentSnapshotResult>;
  getNoVncProxyTarget(workspaceId: string): Promise<string | null>;
  getRuntimeProxyTarget(workspaceId: string): Promise<string | null>;
}
