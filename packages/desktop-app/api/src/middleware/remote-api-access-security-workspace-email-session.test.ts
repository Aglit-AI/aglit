/// <reference types="jest" />
import 'reflect-metadata';
import { describe, expect, it, jest } from '@jest/globals';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import { container } from 'tsyringe';

(globalThis as { ReadableStream?: typeof globalThis.ReadableStream }).ReadableStream =
  ReadableStream as typeof globalThis.ReadableStream;
(globalThis as unknown as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as unknown as { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;

jest.mock('../services/agent/agent-management-service', () => ({
  AgentManagementService: class AgentManagementService {
    getManagedAgentForWorkspace = jest.fn();
  },
}));
jest.mock('../services/auth/api-key-service', () => ({
  ApiKeyService: class ApiKeyService {},
}));
jest.mock('../services/core/file-storage-manager', () => ({
  FileStorageManager: class FileStorageManager {},
}));
jest.mock('../services/system-settings-service', () => ({
  SystemSettingsService: class SystemSettingsService {},
}));
jest.mock('../services/remote/remote-session-service', () => ({
  RemoteSessionService: class RemoteSessionService {},
}));
jest.mock('../services/remote/remote-access-service', () => ({
  PUBLIC_CHAT_SESSION_COOKIE: 'aglit_public_chat_session',
  RemoteAccessService: class RemoteAccessService {},
}));
jest.mock('../services/package/aglit-reference-api-key-service', () => ({
  resolveAglitReferenceAccessByApiKey: jest.fn(),
  validateAgentOrAglitApiKey: jest.fn(),
}));
jest.mock('../services/workspace/workspace-service', () => ({
  getManagedResourcesSnapshot: jest.fn(),
  getManagedWorkspaceDeviceAssignments: jest.fn(),
  resolveManagedWorkspacePrimaryAgentId: jest.fn(),
}));

// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  __testOnly__,
  registeredDeviceScopeMiddleware,
} = require('./remote-api-access-security-middleware');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { AgentManagementService } = require('../services/agent/agent-management-service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { getManagedResourcesSnapshot } = require('../services/workspace/workspace-service');

describe('registered device request scope', () => {
  const run = async (query: Record<string, unknown>, body = {}) => {
    const req: any = { query, body, headers: {}, params: {}, get: () => undefined };
    const res: any = {
      status: jest.fn(function (this: any, code: number) {
        this.statusCode = code;
        return this;
      }),
      json: jest.fn(),
    };
    const next = jest.fn();
    await registeredDeviceScopeMiddleware(req, res, next);
    return { req, res, next };
  };

  it('rejects a selected device without explicit employee and workspace scope', async () => {
    const { res, next } = await run({ registeredDeviceId: 'phone' });
    expect(res.statusCode).toBe(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects conflicting selected devices before assignment lookup', async () => {
    const { res, next } = await run(
      { registeredDeviceId: 'phone', agentId: 'agle' },
      { registeredDeviceId: 'other-phone' }
    );
    expect(res.statusCode).toBe(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects conflicting employee scopes before assignment lookup', async () => {
    const { res, next } = await run(
      { registeredDeviceId: 'phone', agentId: 'agle' },
      { agentId: 'other-employee' }
    );
    expect(res.statusCode).toBe(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('fails closed when code-owned assignments are unavailable', async () => {
    const {
      getManagedWorkspaceDeviceAssignments,
    } = require('../services/workspace/workspace-service');
    const { FileStorageManager } = require('../services/core/file-storage-manager');
    container.registerInstance(FileStorageManager, {});
    getManagedWorkspaceDeviceAssignments.mockRejectedValueOnce(new Error('unavailable'));
    const { res, next } = await run({
      registeredDeviceId: 'phone',
      agentId: 'agle',
      workspaceId: 'workspace',
      deviceId: 'laptop',
    });
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });
});

describe('remote-api-access-security-middleware workspace email session identity', () => {
  it('uses nested tool workspace scope and rejects conflicting explicit scopes', () => {
    const request = {
      params: {},
      query: {},
      headers: {},
      body: {
        params: {
          name: 'p1_task',
          arguments: { action: 'get_reviewers', workspace_id: 'workspace-a' },
        },
      },
    };
    expect(__testOnly__.extractRequestedWorkspaceId(request)).toBe('workspace-a');
    expect(__testOnly__.hasConflictingToolWorkspace(request)).toBe(false);
    expect(
      __testOnly__.hasConflictingToolWorkspace({
        ...request,
        query: { workspaceId: 'workspace-b' },
      })
    ).toBe(true);
    expect(
      __testOnly__.hasConflictingToolWorkspace({
        ...request,
        params: { workspaceId: 'workspace-b' },
      })
    ).toBe(true);
    expect(
      __testOnly__.hasConflictingToolWorkspace({
        ...request,
        body: { ...request.body, workspaceId: 'workspace-b' },
      })
    ).toBe(true);
  });
  it('treats root-agent and assistant as placeholders for workspace-scoped remote chats', () => {
    expect(__testOnly__.isPlaceholderRemoteAgentId('root-agent')).toBe(true);
    expect(__testOnly__.isPlaceholderRemoteAgentId(' assistant ')).toBe(true);
    expect(__testOnly__.isPlaceholderRemoteAgentId('aglit-agle-agent')).toBe(false);
    expect(__testOnly__.isPlaceholderRemoteAgentId('')).toBe(true);
    expect(__testOnly__.isPlaceholderRemoteAgentId(null)).toBe(true);
  });

  it('extracts an explicit agentId from the request body metadata', () => {
    expect(
      __testOnly__.extractExplicitBodyAgentId({
        body: {
          _aglitEncrypted: true,
          agentId: ' aglit-lucas-agent ',
          ciphertext: '...',
        },
      })
    ).toBe('aglit-lucas-agent');
  });

  it('extracts the device without inferring workspace scope from employee URLs', () => {
    expect(
      __testOnly__.extractScopedRemoteBrowserRouteIds(
        '/employees/device_123/chats/session_789?agentId=ignored'
      )
    ).toEqual({
      deviceId: 'device_123',
      workspaceId: null,
    });
  });

  it('resolves code-backed workspace agents through the authoritative scoped agent service', async () => {
    const agent = { id: 'aglit-agle-agent', name: 'Agle' };
    const agentService = new AgentManagementService();
    agentService.getManagedAgentForWorkspace.mockResolvedValue(agent);
    container.registerInstance('AgentManagementService', agentService);
    getManagedResourcesSnapshot.mockClear();

    await expect(
      __testOnly__.resolveManagedWorkspaceAgentConfig(
        'aglit-agle-agent',
        '5c380cb04542b8c3a1d56ae108cd7c7d'
      )
    ).resolves.toBe(agent);
    expect(agentService.getManagedAgentForWorkspace).toHaveBeenCalledWith(
      '5c380cb04542b8c3a1d56ae108cd7c7d',
      'aglit-agle-agent',
      { skipProviderHydration: true }
    );
    expect(getManagedResourcesSnapshot).not.toHaveBeenCalled();
  });

  it('keeps workspace scope out of employee entry URLs', () => {
    expect(
      __testOnly__.extractScopedRemoteBrowserRouteIds('/employees/device_123/chats').workspaceId
    ).toBeNull();
  });

  it('trusts the workspace session email when workspace scope matches and no duplicate header is provided', () => {
    expect(
      __testOnly__.getTrustedWorkspaceEmailSessionIdentity({
        mode: 'remote',
        publicChatSession: {
          authMode: 'email',
          authenticatedEmail: 'Test@Anthropic.com',
          aglitAccess: {
            workspaceId: 'ws_workspace_1',
          },
        },
        requestedWorkspaceId: 'ws_workspace_1',
        requestedRemoteUserEmail: null,
      })
    ).toBe('test@anthropic.com');
  });

  it('trusts the workspace session email when local reference workspace aliases match', () => {
    expect(
      __testOnly__.getTrustedWorkspaceEmailSessionIdentity({
        mode: 'remote',
        publicChatSession: {
          authMode: 'email',
          authenticatedEmail: 'Test@Anthropic.com',
          aglitAccess: {
            workspaceId: 'ws_workspace_1',
          },
        },
        requestedWorkspaceId: 'aglref_ws_workspace_1',
        requestedRemoteUserEmail: null,
      })
    ).toBe('test@anthropic.com');
  });

  it('rejects the session when the requested workspace does not match', () => {
    expect(
      __testOnly__.getTrustedWorkspaceEmailSessionIdentity({
        mode: 'remote',
        publicChatSession: {
          authMode: 'email',
          authenticatedEmail: 'test@anthropic.com',
          aglitAccess: {
            workspaceId: 'ws_workspace_2',
          },
        },
        requestedWorkspaceId: 'ws_workspace_1',
        requestedRemoteUserEmail: null,
      })
    ).toBeNull();
  });

  it('rejects the session when a conflicting remote user email is supplied', () => {
    expect(
      __testOnly__.getTrustedWorkspaceEmailSessionIdentity({
        mode: 'remote',
        publicChatSession: {
          authMode: 'email',
          authenticatedEmail: 'test@anthropic.com',
          aglitAccess: {
            workspaceId: 'ws_workspace_1',
          },
        },
        requestedWorkspaceId: 'ws_workspace_1',
        requestedRemoteUserEmail: 'other@anthropic.com',
      })
    ).toBeNull();
  });

  it('rejects non-email auth sessions', () => {
    expect(
      __testOnly__.getTrustedWorkspaceEmailSessionIdentity({
        mode: 'remote',
        publicChatSession: {
          authMode: 'api_key',
          authenticatedEmail: 'test@anthropic.com',
          aglitAccess: {
            workspaceId: 'ws_workspace_1',
          },
        },
        requestedWorkspaceId: 'ws_workspace_1',
        requestedRemoteUserEmail: null,
      })
    ).toBeNull();
  });
});
