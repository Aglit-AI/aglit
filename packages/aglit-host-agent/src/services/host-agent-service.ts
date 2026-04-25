import type {
  HostAgentSnapshotResult,
  HostAgentWorkspaceDefinition,
  HostAgentWorkspaceStatus,
  WorkspaceHostCapabilities,
} from '@aglit-ai/types';
import type { HypervisorAdapter } from './hypervisor-adapter';

export class HostAgentService {
  constructor(private readonly hypervisorAdapter: HypervisorAdapter) {}

  getCapabilities(): Promise<WorkspaceHostCapabilities> {
    return this.hypervisorAdapter.getCapabilities();
  }

  createWorkspace(definition: HostAgentWorkspaceDefinition): Promise<HostAgentWorkspaceStatus> {
    return this.hypervisorAdapter.createWorkspace(definition);
  }

  startWorkspace(workspaceId: string): Promise<HostAgentWorkspaceStatus> {
    return this.hypervisorAdapter.startWorkspace(workspaceId);
  }

  stopWorkspace(workspaceId: string): Promise<HostAgentWorkspaceStatus> {
    return this.hypervisorAdapter.stopWorkspace(workspaceId);
  }

  suspendWorkspace(workspaceId: string): Promise<HostAgentWorkspaceStatus> {
    return this.hypervisorAdapter.suspendWorkspace(workspaceId);
  }

  deleteWorkspace(workspaceId: string): Promise<void> {
    return this.hypervisorAdapter.deleteWorkspace(workspaceId);
  }

  getWorkspaceStatus(workspaceId: string): Promise<HostAgentWorkspaceStatus> {
    return this.hypervisorAdapter.getWorkspaceStatus(workspaceId);
  }

  snapshotWorkspace(workspaceId: string): Promise<HostAgentSnapshotResult> {
    return this.hypervisorAdapter.snapshotWorkspace(workspaceId);
  }

  getNoVncProxyTarget(workspaceId: string): Promise<string | null> {
    return this.hypervisorAdapter.getNoVncProxyTarget(workspaceId);
  }

  getRuntimeProxyTarget(workspaceId: string): Promise<string | null> {
    return this.hypervisorAdapter.getRuntimeProxyTarget(workspaceId);
  }
}
