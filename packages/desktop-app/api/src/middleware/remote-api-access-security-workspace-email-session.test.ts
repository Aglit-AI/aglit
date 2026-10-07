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

jest.mock('./employee-task-delegation-auth', () => ({
  authenticateEmployeeTaskDelegation: jest.fn(),
}));
jest.mock('../services/devices/employee-device-scope', () => ({
  resolveKeyBoundEmployeeScope: jest.fn(),
}));
jest.mock('../services/remote/notification-session-scope', () => ({
  canReceiveSessionAttention: jest.fn(),
  resolveLocalAttentionOwner: jest.fn(),
}));
jest.mock('../routers/remote-access-assets-server', () => ({
  loadChatResources: jest.fn(),
}));
jest.mock('../routers/remote-access-two-factor-middleware', () => ({
  requireTwoFactorSession: jest.fn(),
}));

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
jest.mock('../services/chat/session-config-utils', () => ({
  getLocalSessionDeviceId: () => 'laptop',
}));
jest.mock('../services/tool/first-party-providers/system/tools/workspace-scope', () => ({
  resolveWorkspaceScope: jest.fn(),
}));
jest.mock('../services/devices/registered-device-service', () => ({
  resolveAssignedDeviceConnection: jest.fn(),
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
  const {
    resolveWorkspaceScope,
  } = require('../services/tool/first-party-providers/system/tools/workspace-scope');
  const {
    resolveAssignedDeviceConnection,
  } = require('../services/devices/registered-device-service');
  const {
    getManagedWorkspaceDeviceAssignments,
  } = require('../services/workspace/workspace-service');
  const { FileStorageManager } = require('../services/core/file-storage-manager');
  beforeEach(() => {
    container.registerInstance(FileStorageManager, {});
    resolveWorkspaceScope
      .mockReset()
      .mockResolvedValue({ workspaceId: 'workspace', workspaceIdSource: 'device' });
    getManagedWorkspaceDeviceAssignments.mockReset().mockResolvedValue([]);
    resolveAssignedDeviceConnection.mockReset().mockReturnValue({ transport: 'ios_bridge' });
  });
  const run = async (query: Record<string, unknown>, body = {}, params = {}) => {
    const req: any = { query, body, headers: {}, params, get: () => undefined };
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

  it('rejects a selected device without explicit employee and laptop scope', async () => {
    const { res, next } = await run({ registeredDeviceId: 'phone' });
    expect(res.statusCode).toBe(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('resolves the configured team without a retired workspace selector', async () => {
    const { req, res, next } = await run({
      registeredDeviceId: 'phone',
      agentId: 'agle',
      deviceId: 'laptop',
    });
    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(resolveAssignedDeviceConnection).toHaveBeenCalledWith(
      expect.anything(),
      [],
      { workspaceId: 'workspace', agentId: 'agle', primaryLaptopDeviceId: 'laptop' },
      'phone',
      'screen_view',
      'laptop'
    );
    expect(req.registeredDeviceTarget.workspaceId).toBe('workspace');
  });

  it('denies foreign laptop and unconfigured team scope before assignment lookup', async () => {
    for (const source of ['default', undefined]) {
      resolveWorkspaceScope.mockResolvedValueOnce({
        workspaceId: 'workspace',
        workspaceIdSource: source,
      });
      const { res, next } = await run({
        registeredDeviceId: 'phone',
        agentId: 'agle',
        deviceId: 'laptop',
      });
      expect(res.statusCode).toBe(403);
      expect(next).not.toHaveBeenCalled();
    }
    const { res, next } = await run({
      registeredDeviceId: 'phone',
      agentId: 'agle',
      deviceId: 'foreign',
    });
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
    expect(getManagedWorkspaceDeviceAssignments).not.toHaveBeenCalled();
  });

  it('preserves denial for an unassigned selected device', async () => {
    resolveAssignedDeviceConnection.mockImplementationOnce(() => {
      throw new Error('unassigned');
    });
    const { res, next } = await run({
      registeredDeviceId: 'phone',
      agentId: 'agle',
      deviceId: 'laptop',
    });
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('denies a conflicting legacy workspace and ambiguous configured team', async () => {
    const query = { registeredDeviceId: 'phone', agentId: 'agle', deviceId: 'laptop' };
    const conflicting = await run(query, {}, { workspaceId: 'foreign' });
    expect(conflicting.res.statusCode).toBe(403);
    expect(conflicting.next).not.toHaveBeenCalled();
    resolveWorkspaceScope.mockRejectedValueOnce(new Error('ambiguous'));
    const ambiguous = await run(query);
    expect(ambiguous.res.statusCode).toBe(403);
    expect(ambiguous.next).not.toHaveBeenCalled();
    expect(resolveAssignedDeviceConnection).not.toHaveBeenCalled();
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
      deviceId: 'laptop',
    });
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });
});

describe('remote-api-access-security-middleware workspace email session identity', () => {
  it('keeps ordinary tool execution free of routing scope', () => {
    const request = {
      params: {},
      query: {},
      headers: {},
      body: {
        params: {
          name: 'p1_task',
          arguments: { action: 'get_reviewers' },
        },
      },
    };
    expect(__testOnly__.extractRequestedWorkspaceId(request)).toBeNull();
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
      __testOnly__.extractScopedRemoteBrowserRouteIds('/employees/device_123/chats').deviceId
    ).toBe('device_123');
  });

  it('trusts the workspace session email when workspace scope matches and no duplicate header is provided', () => {
    expect(
      __testOnly__.getTrustedWorkspaceEmailSessionIdentity({
        mode: 'remote',
        publicChatSession: {
          authMode: 'email',
          authenticatedEmail: 'Test@Anthropic.com',
          aglitAccess: {},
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
          aglitAccess: {},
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
          aglitAccess: {},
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
          aglitAccess: {},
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
          aglitAccess: {},
        },
        requestedWorkspaceId: 'ws_workspace_1',
        requestedRemoteUserEmail: null,
      })
    ).toBeNull();
  });
});
