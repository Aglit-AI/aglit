import type {
  HostAgentSnapshotResult,
  HostAgentWorkspaceDefinition,
  HostAgentWorkspaceStatus,
  WorkspaceHostCapabilities,
} from '@aglit-ai/types';
import { FetchWorkspaceHostAgentClient, type WorkspaceHostAgentClient } from '../host-agent-client';
import { WorkspaceHostRegistryService } from '../workspace-host-registry-service';
import {
  InMemoryWorkspaceOrchestratorStore,
  WorkspaceOrchestratorService,
} from '../workspace-orchestrator-service';

class FakeHostAgentClient implements WorkspaceHostAgentClient {
  readonly statuses = new Map<string, HostAgentWorkspaceStatus>();

  async getHostCapabilities(): Promise<WorkspaceHostCapabilities> {
    throw new Error('not implemented in test');
  }

  async createWorkspace(
    _hostBaseUrl: string,
    definition: HostAgentWorkspaceDefinition
  ): Promise<HostAgentWorkspaceStatus> {
    const status: HostAgentWorkspaceStatus = {
      workspaceId: definition.workspaceId,
      vmExternalId: `vm_${definition.workspaceId}`,
      state: 'stopped',
      persistentDiskPath: `/var/lib/aglit/workspaces/${definition.workspaceId}/disk.qcow2`,
      connectionInfo: null,
      updatedAt: new Date().toISOString(),
    };
    this.statuses.set(definition.workspaceId, status);
    return status;
  }

  async startWorkspace(
    _hostBaseUrl: string,
    workspaceId: string
  ): Promise<HostAgentWorkspaceStatus> {
    const status = this.requireStatus(workspaceId, 'running');
    status.connectionInfo = {
      workspaceId,
      protocol: 'novnc',
      url: `https://remote.example.test/workspaces/${workspaceId}`,
      token: 'token123',
      expiresAt: '2099-01-01T00:00:00.000Z',
      agentApiBaseUrl: 'https://agent.example.test',
    };
    status.updatedAt = new Date().toISOString();
    return structuredClone(status);
  }

  async stopWorkspace(
    _hostBaseUrl: string,
    workspaceId: string
  ): Promise<HostAgentWorkspaceStatus> {
    const status = this.requireStatus(workspaceId, 'stopped');
    status.connectionInfo = null;
    status.updatedAt = new Date().toISOString();
    return structuredClone(status);
  }

  async suspendWorkspace(
    _hostBaseUrl: string,
    workspaceId: string
  ): Promise<HostAgentWorkspaceStatus> {
    const status = this.requireStatus(workspaceId, 'suspended');
    status.updatedAt = new Date().toISOString();
    return structuredClone(status);
  }

  async deleteWorkspace(_hostBaseUrl: string, workspaceId: string): Promise<void> {
    this.statuses.delete(workspaceId);
  }

  async getWorkspaceStatus(
    _hostBaseUrl: string,
    workspaceId: string
  ): Promise<HostAgentWorkspaceStatus> {
    return structuredClone(this.requireStatus(workspaceId));
  }

  async snapshotWorkspace(
    _hostBaseUrl: string,
    workspaceId: string
  ): Promise<HostAgentSnapshotResult> {
    return {
      workspaceId,
      snapshotId: `snap_${workspaceId}`,
      createdAt: new Date().toISOString(),
    };
  }

  private requireStatus(workspaceId: string, nextState?: HostAgentWorkspaceStatus['state']) {
    const status = this.statuses.get(workspaceId);
    if (!status) {
      throw new Error(`Unknown status for workspace ${workspaceId}`);
    }
    if (nextState) {
      status.state = nextState;
    }
    return status;
  }
}

describe('WorkspaceOrchestratorService', () => {
  it('allocates a workspace onto a host and can start it later', async () => {
    const hostRegistry = new WorkspaceHostRegistryService();
    hostRegistry.registerHost({
      hostId: 'host-1',
      baseUrl: 'http://127.0.0.1:4010',
      zone: 'local',
      displayName: 'Local Host',
      capacity: {
        cpuThreads: 20,
        memoryMb: 32768,
        diskGb: 1000,
        maxRunningWorkspaces: 8,
      },
      usage: {
        runningWorkspaces: 0,
        cpuThreadsReserved: 0,
        memoryMbReserved: 0,
        diskGbReserved: 0,
      },
      supportsSnapshots: true,
      supportedGuestImages: ['ubuntu-desktop-stable'],
      lastHeartbeatAt: new Date().toISOString(),
    });

    const service = new WorkspaceOrchestratorService(
      new InMemoryWorkspaceOrchestratorStore(),
      hostRegistry,
      new FakeHostAgentClient()
    );

    const allocated = await service.allocateWorkspace({ userId: 'user-1' });
    expect(allocated.hostId).toBe('host-1');
    expect(allocated.state).toBe('stopped');
    expect(allocated.persistentDiskPath).toContain(allocated.workspaceId);

    const running = await service.startWorkspace(allocated.workspaceId);
    expect(running.state).toBe('running');
    expect(running.connectionInfo?.protocol).toBe('novnc');
  });

  it('translates host agent fetch responses through the client', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        hostId: 'host-1',
        displayName: 'Local Host',
        capacity: {
          cpuThreads: 20,
          memoryMb: 32768,
          diskGb: 1000,
          maxRunningWorkspaces: 8,
        },
        usage: {
          runningWorkspaces: 0,
          cpuThreadsReserved: 0,
          memoryMbReserved: 0,
          diskGbReserved: 0,
        },
        supportsSnapshots: true,
        supportedGuestImages: ['ubuntu-desktop-stable'],
      }),
    })) as unknown as typeof fetch;

    const client = new FetchWorkspaceHostAgentClient(fetchMock);
    const capabilities = await client.getHostCapabilities('http://127.0.0.1:4010');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capabilities.hostId).toBe('host-1');
  });
});
