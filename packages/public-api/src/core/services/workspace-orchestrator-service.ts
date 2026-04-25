import type {
  AllocateWorkspaceInput,
  HostAgentWorkspaceStatus,
  WorkspaceAssignmentScopeType,
  WorkspaceConnectionInfo,
  WorkspaceGuestImage,
  WorkspaceRecord,
  WorkspaceResourceSpec,
  WorkspaceVmState,
} from '@aglit-ai/types';
import { WorkspaceHostRegistryService } from './workspace-host-registry-service';
import type { WorkspaceHostAgentClient } from './host-agent-client';

const DEFAULT_RESOURCES: WorkspaceResourceSpec = {
  vcpuCount: 1,
  memoryMb: 2048,
  diskGb: 30,
};

const DEFAULT_GUEST_IMAGE: WorkspaceGuestImage = 'ubuntu-desktop-stable';

const nowIso = (): string => new Date().toISOString();

const randomId = (prefix: string): string => `${prefix}_${Math.random().toString(36).slice(2, 10)}`;

export interface WorkspaceOrchestratorStore {
  saveWorkspace(record: WorkspaceRecord): Promise<void>;
  getWorkspace(workspaceId: string): Promise<WorkspaceRecord | null>;
  getWorkspaceByUserId(userId: string): Promise<WorkspaceRecord | null>;
  getWorkspaceByAssignment(
    userId: string,
    scopeType: WorkspaceAssignmentScopeType,
    scopeId: string | null
  ): Promise<WorkspaceRecord | null>;
  deleteWorkspace(workspaceId: string): Promise<void>;
}

export class InMemoryWorkspaceOrchestratorStore implements WorkspaceOrchestratorStore {
  private readonly workspacesById = new Map<string, WorkspaceRecord>();
  private readonly workspaceIdByUser = new Map<string, string>();
  private readonly workspaceIdByAssignment = new Map<string, string>();

  private buildAssignmentKey(
    userId: string,
    scopeType: WorkspaceAssignmentScopeType,
    scopeId: string | null
  ): string {
    return `${scopeType}:${scopeId ?? '__personal__'}:${userId}`;
  }

  async saveWorkspace(record: WorkspaceRecord): Promise<void> {
    this.workspacesById.set(record.workspaceId, structuredClone(record));
    this.workspaceIdByUser.set(record.userId, record.workspaceId);
    this.workspaceIdByAssignment.set(
      this.buildAssignmentKey(record.userId, record.assignmentScopeType, record.assignmentScopeId),
      record.workspaceId
    );
  }

  async getWorkspace(workspaceId: string): Promise<WorkspaceRecord | null> {
    const record = this.workspacesById.get(workspaceId);
    return record ? structuredClone(record) : null;
  }

  async getWorkspaceByUserId(userId: string): Promise<WorkspaceRecord | null> {
    const workspaceId = this.workspaceIdByUser.get(userId);
    return workspaceId ? this.getWorkspace(workspaceId) : null;
  }

  async getWorkspaceByAssignment(
    userId: string,
    scopeType: WorkspaceAssignmentScopeType,
    scopeId: string | null
  ): Promise<WorkspaceRecord | null> {
    const workspaceId = this.workspaceIdByAssignment.get(
      this.buildAssignmentKey(userId, scopeType, scopeId)
    );
    return workspaceId ? this.getWorkspace(workspaceId) : null;
  }

  async deleteWorkspace(workspaceId: string): Promise<void> {
    const record = this.workspacesById.get(workspaceId);
    if (record) {
      this.workspaceIdByUser.delete(record.userId);
      this.workspaceIdByAssignment.delete(
        this.buildAssignmentKey(record.userId, record.assignmentScopeType, record.assignmentScopeId)
      );
      this.workspacesById.delete(workspaceId);
    }
  }
}

export class WorkspaceOrchestratorService {
  constructor(
    private readonly store: WorkspaceOrchestratorStore,
    private readonly hostRegistry: WorkspaceHostRegistryService,
    private readonly hostAgentClient: WorkspaceHostAgentClient
  ) {}

  async allocateWorkspace(input: AllocateWorkspaceInput): Promise<WorkspaceRecord> {
    const assignmentScopeType = input.assignmentScopeType ?? 'personal';
    const assignmentScopeId = input.assignmentScopeId ?? null;
    const existing = await this.store.getWorkspaceByAssignment(
      input.userId,
      assignmentScopeType,
      assignmentScopeId
    );
    if (existing) {
      return existing;
    }

    const resources: WorkspaceResourceSpec = {
      ...DEFAULT_RESOURCES,
      ...input.resources,
    };
    const host = this.hostRegistry.pickHost(resources);
    if (!host) {
      throw new Error('No workspace host has enough available capacity');
    }

    this.hostRegistry.reserveResources(host.hostId, resources);

    const workspaceId = input.workspaceId?.trim() || randomId('ws');
    const createdAt = nowIso();
    const pendingRecord: WorkspaceRecord = {
      workspaceId,
      userId: input.userId,
      assignmentScopeType,
      assignmentScopeId,
      hostId: host.hostId,
      vmExternalId: null,
      state: 'provisioning',
      guestImage: input.guestImage ?? DEFAULT_GUEST_IMAGE,
      resources,
      persistentDiskPath: null,
      createdAt,
      updatedAt: createdAt,
      lastStartedAt: null,
      lastSeenAt: null,
      connectionInfo: null,
    };
    await this.store.saveWorkspace(pendingRecord);

    const hostStatus = await this.hostAgentClient.createWorkspace(host.baseUrl, {
      workspaceId,
      userId: input.userId,
      guestImage: pendingRecord.guestImage,
      resources,
    });
    const persisted = this.mergeHostStatus(pendingRecord, hostStatus);
    await this.store.saveWorkspace(persisted);
    return persisted;
  }

  async startWorkspace(workspaceId: string): Promise<WorkspaceRecord> {
    return this.transitionWorkspace(workspaceId, 'starting', record =>
      this.hostAgentClient.startWorkspace(this.requireHostBaseUrl(record), record.workspaceId)
    );
  }

  async stopWorkspace(workspaceId: string): Promise<WorkspaceRecord> {
    return this.transitionWorkspace(workspaceId, 'stopped', record =>
      this.hostAgentClient.stopWorkspace(this.requireHostBaseUrl(record), record.workspaceId)
    );
  }

  async suspendWorkspace(workspaceId: string): Promise<WorkspaceRecord> {
    return this.transitionWorkspace(workspaceId, 'suspended', record =>
      this.hostAgentClient.suspendWorkspace(this.requireHostBaseUrl(record), record.workspaceId)
    );
  }

  async refreshWorkspaceStatus(workspaceId: string): Promise<WorkspaceRecord> {
    const record = await this.requireWorkspace(workspaceId);
    const hostStatus = await this.hostAgentClient.getWorkspaceStatus(
      this.requireHostBaseUrl(record),
      workspaceId
    );
    const updated = this.mergeHostStatus(record, hostStatus);
    await this.store.saveWorkspace(updated);
    return updated;
  }

  async getConnectionInfo(workspaceId: string): Promise<WorkspaceConnectionInfo | null> {
    const workspace = await this.refreshWorkspaceStatus(workspaceId);
    return workspace.connectionInfo;
  }

  async deleteWorkspace(workspaceId: string): Promise<void> {
    const record = await this.requireWorkspace(workspaceId);
    await this.hostAgentClient.deleteWorkspace(this.requireHostBaseUrl(record), workspaceId);
    this.hostRegistry.releaseResources(record.hostId!, record.resources);
    await this.store.deleteWorkspace(workspaceId);
  }

  private async transitionWorkspace(
    workspaceId: string,
    fallbackState: WorkspaceVmState,
    callback: (record: WorkspaceRecord) => Promise<HostAgentWorkspaceStatus>
  ): Promise<WorkspaceRecord> {
    const record = await this.requireWorkspace(workspaceId);
    const hostStatus = await callback(record);
    const updated = this.mergeHostStatus(
      {
        ...record,
        state: fallbackState,
        updatedAt: nowIso(),
      },
      hostStatus
    );
    await this.store.saveWorkspace(updated);
    return updated;
  }

  private mergeHostStatus(
    record: WorkspaceRecord,
    hostStatus: HostAgentWorkspaceStatus
  ): WorkspaceRecord {
    return {
      ...record,
      vmExternalId: hostStatus.vmExternalId,
      state: hostStatus.state,
      persistentDiskPath: hostStatus.persistentDiskPath,
      connectionInfo: hostStatus.connectionInfo,
      updatedAt: hostStatus.updatedAt,
      lastStartedAt:
        hostStatus.state === 'running' || hostStatus.state === 'idle'
          ? hostStatus.updatedAt
          : record.lastStartedAt,
      lastSeenAt:
        hostStatus.state === 'running' || hostStatus.state === 'idle'
          ? hostStatus.updatedAt
          : record.lastSeenAt,
    };
  }

  private async requireWorkspace(workspaceId: string): Promise<WorkspaceRecord> {
    const record = await this.store.getWorkspace(workspaceId);
    if (!record) {
      throw new Error(`Unknown workspace: ${workspaceId}`);
    }
    return record;
  }

  private requireHostBaseUrl(record: WorkspaceRecord): string {
    if (!record.hostId) {
      throw new Error(`Workspace ${record.workspaceId} is not assigned to a host`);
    }
    const host = this.hostRegistry.getHost(record.hostId);
    if (!host) {
      throw new Error(`Workspace host ${record.hostId} is not registered`);
    }
    return host.baseUrl;
  }
}
