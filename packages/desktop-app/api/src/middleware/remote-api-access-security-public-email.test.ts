/// <reference types="jest" />
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockGetResolvedAgentId = jest.fn() as jest.Mock;
const mockAgentManagementService = {
  getAgent: jest.fn() as jest.Mock,
};
const mockApiKeyService = {
  validateApiKey: jest.fn() as jest.Mock,
};
const mockValidateAgentOrAglitApiKey = jest.fn() as jest.Mock;
const mockStorageManager = {
  get: jest.fn() as jest.Mock,
};

jest.mock('./subdomain-resolver-middleware.js', () => ({
  getResolvedAgentId: mockGetResolvedAgentId,
}));

jest.mock('../services/agent/agent-management-service.js', () => ({
  AgentManagementService: class AgentManagementService {},
}));

jest.mock('../services/auth/api-key-service.js', () => ({
  ApiKeyService: class ApiKeyService {},
}));

jest.mock('../services/package/aglit-reference-api-key-service.js', () => ({
  validateAgentOrAglitApiKey: (...args: unknown[]) => mockValidateAgentOrAglitApiKey(...args),
  resolveAglitReferenceAccessByApiKey: jest.fn(async () => null),
}));

jest.mock('../services/system-settings-service.js', () => ({
  SystemSettingsService: class SystemSettingsService {},
}));

jest.mock('../services/remote/remote-session-service.js', () => ({
  RemoteSessionService: class RemoteSessionService {},
}));

jest.mock('../services/remote/remote-access-service.js', () => ({
  RemoteAccessService: class RemoteAccessService {},
  PUBLIC_CHAT_SESSION_COOKIE: 'aglit_public_chat_session',
}));

jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn((token: any) => {
      if (token?.name === 'AgentManagementService' || token === 'AgentManagementService') {
        return mockAgentManagementService;
      }
      if (token?.name === 'ApiKeyService' || token === 'ApiKeyService') {
        return mockApiKeyService;
      }
      if (token?.name === 'StorageManager' || token === 'StorageManager') {
        return mockStorageManager;
      }
      return {};
    }),
  },
  injectable: () => (target: any) => target,
  singleton: () => (target: any) => target,
  inject: () => () => {},
  delay: (factory: any) => factory,
}));

import { createRemoteAccessSecurityMiddleware } from './remote-api-access-security-middleware';

describe('remote-api-access-security-middleware public workspace email auth', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (mockStorageManager.get as any).mockResolvedValue({
      id: 'aglref_workspace_1',
      enabled: true,
      primaryAssistantAgentId: 'importanthropic-agent',
    });
    (mockGetResolvedAgentId as any).mockRejectedValue(new Error('no subdomain agent'));
    (mockValidateAgentOrAglitApiKey as any).mockResolvedValue({ valid: true, source: 'agent' });
    (mockAgentManagementService.getAgent as any).mockResolvedValue({
      id: 'importanthropic-agent',
      remotePublicChatEnabled: true,
    });
  });

  it('ignores passive oauth email headers for remote-chat workspace requests', async () => {
    const middleware = createRemoteAccessSecurityMiddleware('remote-chat');
    const req: any = {
      method: 'POST',
      path: '/chats/auth',
      originalUrl: '/chats/auth?workspaceId=aglref_workspace_1',
      headers: {
        host: 'localhost:49218',
        'x-cloudflare-oauth-email': 'allen@aglit.ai',
        'x-aglit-auth-mode': 'oauth',
      },
      query: {
        workspaceId: 'aglref_workspace_1',
      },
      params: {},
      cookies: {},
      body: {},
      ip: '127.0.0.1',
    };

    const res: any = {
      statusCode: 200,
      status: jest.fn((code: number) => {
        res.statusCode = code;
        return res;
      }),
      json: jest.fn((payload: any) => {
        res.body = payload;
        return res;
      }),
    };
    const next = jest.fn();

    await middleware(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalledWith(401);
    expect(res.body?.code).not.toBe('REMOTE_USER_SIGNATURE_REQUIRED');
  });

  it('prefers the workspace primary assistant over a generic resolved agent for scoped public routes', async () => {
    (mockGetResolvedAgentId as any).mockResolvedValue('root-agent');
    const middleware = createRemoteAccessSecurityMiddleware('remote-chat');
    const req: any = {
      method: 'GET',
      path: '/chats',
      originalUrl: '/chats?workspaceId=aglref_workspace_1',
      headers: {
        host: 'localhost:49218',
      },
      query: {
        workspaceId: 'aglref_workspace_1',
      },
      params: {},
      cookies: {},
      body: {},
      ip: '127.0.0.1',
    };

    const res: any = {
      statusCode: 200,
      status: jest.fn((code: number) => {
        res.statusCode = code;
        return res;
      }),
      json: jest.fn((payload: any) => {
        res.body = payload;
        return res;
      }),
    };
    const next = jest.fn();

    await middleware(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.agentId).toBe('importanthropic-agent');
    expect(req.query.agentId).toBe('importanthropic-agent');
  });
});
