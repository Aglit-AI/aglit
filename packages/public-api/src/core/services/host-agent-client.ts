import type {
  HostAgentSnapshotResult,
  HostAgentWorkspaceDefinition,
  HostAgentWorkspaceStatus,
  WorkspaceHostCapabilities,
} from '@aglit-ai/types';

export interface WorkspaceHostAgentClient {
  getHostCapabilities(hostBaseUrl: string): Promise<WorkspaceHostCapabilities>;
  createWorkspace(
    hostBaseUrl: string,
    definition: HostAgentWorkspaceDefinition
  ): Promise<HostAgentWorkspaceStatus>;
  startWorkspace(hostBaseUrl: string, workspaceId: string): Promise<HostAgentWorkspaceStatus>;
  stopWorkspace(hostBaseUrl: string, workspaceId: string): Promise<HostAgentWorkspaceStatus>;
  suspendWorkspace(hostBaseUrl: string, workspaceId: string): Promise<HostAgentWorkspaceStatus>;
  deleteWorkspace(hostBaseUrl: string, workspaceId: string): Promise<void>;
  getWorkspaceStatus(hostBaseUrl: string, workspaceId: string): Promise<HostAgentWorkspaceStatus>;
  snapshotWorkspace(hostBaseUrl: string, workspaceId: string): Promise<HostAgentSnapshotResult>;
}

type HostAgentRequestOptions = {
  authToken?: string | null;
};

const expectOk = async <T>(response: Response): Promise<T> => {
  if (!response.ok) {
    throw new Error(`Host agent request failed with status ${response.status}`);
  }
  return (await response.json()) as T;
};

export class FetchWorkspaceHostAgentClient implements WorkspaceHostAgentClient {
  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly options: HostAgentRequestOptions = {}
  ) {}

  private buildHeaders(extraHeaders?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {
      ...(extraHeaders || {}),
    };
    const authToken = this.options.authToken?.trim();
    if (authToken) {
      headers.authorization = `Bearer ${authToken}`;
    }
    return headers;
  }

  async getHostCapabilities(hostBaseUrl: string): Promise<WorkspaceHostCapabilities> {
    const response = await this.fetchImpl(new URL('/v1/hosts/self', hostBaseUrl), {
      headers: this.buildHeaders(),
    });
    return expectOk<WorkspaceHostCapabilities>(response);
  }

  async createWorkspace(
    hostBaseUrl: string,
    definition: HostAgentWorkspaceDefinition
  ): Promise<HostAgentWorkspaceStatus> {
    const response = await this.fetchImpl(new URL('/v1/workspaces', hostBaseUrl), {
      method: 'POST',
      headers: this.buildHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify(definition),
    });
    return expectOk<HostAgentWorkspaceStatus>(response);
  }

  async startWorkspace(
    hostBaseUrl: string,
    workspaceId: string
  ): Promise<HostAgentWorkspaceStatus> {
    const response = await this.fetchImpl(
      new URL(`/v1/workspaces/${encodeURIComponent(workspaceId)}/start`, hostBaseUrl),
      { method: 'POST', headers: this.buildHeaders() }
    );
    return expectOk<HostAgentWorkspaceStatus>(response);
  }

  async stopWorkspace(hostBaseUrl: string, workspaceId: string): Promise<HostAgentWorkspaceStatus> {
    const response = await this.fetchImpl(
      new URL(`/v1/workspaces/${encodeURIComponent(workspaceId)}/stop`, hostBaseUrl),
      { method: 'POST', headers: this.buildHeaders() }
    );
    return expectOk<HostAgentWorkspaceStatus>(response);
  }

  async suspendWorkspace(
    hostBaseUrl: string,
    workspaceId: string
  ): Promise<HostAgentWorkspaceStatus> {
    const response = await this.fetchImpl(
      new URL(`/v1/workspaces/${encodeURIComponent(workspaceId)}/suspend`, hostBaseUrl),
      { method: 'POST', headers: this.buildHeaders() }
    );
    return expectOk<HostAgentWorkspaceStatus>(response);
  }

  async deleteWorkspace(hostBaseUrl: string, workspaceId: string): Promise<void> {
    const response = await this.fetchImpl(
      new URL(`/v1/workspaces/${encodeURIComponent(workspaceId)}`, hostBaseUrl),
      { method: 'DELETE', headers: this.buildHeaders() }
    );
    if (!response.ok) {
      throw new Error(`Host agent delete failed with status ${response.status}`);
    }
  }

  async getWorkspaceStatus(
    hostBaseUrl: string,
    workspaceId: string
  ): Promise<HostAgentWorkspaceStatus> {
    const response = await this.fetchImpl(
      new URL(`/v1/workspaces/${encodeURIComponent(workspaceId)}`, hostBaseUrl),
      { headers: this.buildHeaders() }
    );
    return expectOk<HostAgentWorkspaceStatus>(response);
  }

  async snapshotWorkspace(
    hostBaseUrl: string,
    workspaceId: string
  ): Promise<HostAgentSnapshotResult> {
    const response = await this.fetchImpl(
      new URL(`/v1/workspaces/${encodeURIComponent(workspaceId)}/snapshot`, hostBaseUrl),
      { method: 'POST', headers: this.buildHeaders() }
    );
    return expectOk<HostAgentSnapshotResult>(response);
  }
}
