import type {
  HostAgentSnapshotResult,
  HostAgentWorkspaceDefinition,
  HostAgentWorkspaceStatus,
  WorkspaceConnectionInfo,
  WorkspaceHostCapabilities,
} from '@aglit-ai/types';
import type { HostAgentConfig } from '../config';
import type { HypervisorAdapter } from './hypervisor-adapter';

const nowIso = (): string => new Date().toISOString();

export class InMemoryHypervisorAdapter implements HypervisorAdapter {
  private readonly statuses = new Map<string, HostAgentWorkspaceStatus>();
  private readonly usage = {
    runningWorkspaces: 0,
    cpuThreadsReserved: 0,
    memoryMbReserved: 0,
    diskGbReserved: 0,
  };

  constructor(private readonly config: HostAgentConfig) {}

  async getCapabilities(): Promise<WorkspaceHostCapabilities> {
    return {
      hostId: this.config.hostId,
      displayName: this.config.displayName,
      capacity: { ...this.config.capacity },
      usage: { ...this.usage },
      supportsSnapshots: true,
      supportedGuestImages: ['ubuntu-desktop-stable'],
    };
  }

  async createWorkspace(
    definition: HostAgentWorkspaceDefinition
  ): Promise<HostAgentWorkspaceStatus> {
    this.usage.cpuThreadsReserved += definition.resources.vcpuCount;
    this.usage.memoryMbReserved += definition.resources.memoryMb;
    this.usage.diskGbReserved += definition.resources.diskGb;

    const status: HostAgentWorkspaceStatus = {
      workspaceId: definition.workspaceId,
      vmExternalId: `vm_${definition.workspaceId}`,
      state: 'stopped',
      persistentDiskPath: `/var/lib/aglit/workspaces/${definition.workspaceId}/disk.qcow2`,
      connectionInfo: null,
      updatedAt: nowIso(),
    };
    this.statuses.set(definition.workspaceId, status);
    return structuredClone(status);
  }

  async startWorkspace(workspaceId: string): Promise<HostAgentWorkspaceStatus> {
    const status = this.requireStatus(workspaceId);
    if (status.state !== 'running') {
      this.usage.runningWorkspaces += 1;
    }
    status.state = 'running';
    status.connectionInfo = this.buildConnectionInfo(workspaceId);
    status.updatedAt = nowIso();
    return structuredClone(status);
  }

  async stopWorkspace(workspaceId: string): Promise<HostAgentWorkspaceStatus> {
    const status = this.requireStatus(workspaceId);
    if (status.state === 'running') {
      this.usage.runningWorkspaces = Math.max(0, this.usage.runningWorkspaces - 1);
    }
    status.state = 'stopped';
    status.connectionInfo = null;
    status.updatedAt = nowIso();
    return structuredClone(status);
  }

  async suspendWorkspace(workspaceId: string): Promise<HostAgentWorkspaceStatus> {
    const status = this.requireStatus(workspaceId);
    if (status.state === 'running') {
      this.usage.runningWorkspaces = Math.max(0, this.usage.runningWorkspaces - 1);
    }
    status.state = 'suspended';
    status.updatedAt = nowIso();
    return structuredClone(status);
  }

  async deleteWorkspace(workspaceId: string): Promise<void> {
    const existing = this.statuses.get(workspaceId);
    if (existing?.state === 'running') {
      this.usage.runningWorkspaces = Math.max(0, this.usage.runningWorkspaces - 1);
    }
    this.statuses.delete(workspaceId);
  }

  async getWorkspaceStatus(workspaceId: string): Promise<HostAgentWorkspaceStatus> {
    return structuredClone(this.requireStatus(workspaceId));
  }

  async snapshotWorkspace(workspaceId: string): Promise<HostAgentSnapshotResult> {
    this.requireStatus(workspaceId);
    return {
      workspaceId,
      snapshotId: `snap_${workspaceId}_${Date.now()}`,
      createdAt: nowIso(),
    };
  }

  async getNoVncProxyTarget(_workspaceId: string): Promise<string | null> {
    return null;
  }

  async getRuntimeProxyTarget(_workspaceId: string): Promise<string | null> {
    return null;
  }

  private buildConnectionInfo(workspaceId: string): WorkspaceConnectionInfo {
    return {
      workspaceId,
      protocol: 'novnc',
      url: `https://${this.config.hostId}.internal/workspaces/${workspaceId}`,
      token: `dev-token-${workspaceId}`,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      agentApiBaseUrl: `https://${this.config.hostId}.internal/runtime`,
    };
  }

  private requireStatus(workspaceId: string): HostAgentWorkspaceStatus {
    const status = this.statuses.get(workspaceId);
    if (!status) {
      throw new Error(`Workspace ${workspaceId} is not known on host ${this.config.hostId}`);
    }
    return status;
  }
}
