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
const mockSystemSettingsService = {
  isAnywhereAccessEnabled: jest.fn() as jest.Mock,
};
const mockRemoteAccessService = {
  validatePublicChatSession: jest.fn(() => null) as unknown as jest.Mock,
  resolveWorkspacePublicChatSession: jest.fn(() => null) as unknown as jest.Mock,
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
      if (token?.name === 'RemoteAccessService' || token === 'RemoteAccessService') {
        return mockRemoteAccessService;
      }
      if (token?.name === 'ApiKeyService' || token === 'ApiKeyService') {
        return mockApiKeyService;
      }
      if (token?.name === 'StorageManager' || token === 'StorageManager') {
        return mockStorageManager;
      }
      if (token?.name === 'SystemSettingsService' || token === 'SystemSettingsService') {
        return mockSystemSettingsService;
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

const invoke = async (reqOverrides: Record<string, unknown>) => {
  const middleware = createRemoteAccessSecurityMiddleware('remote-chat');
  const req: any = {
    method: 'GET',
    path: '/',
    originalUrl: '/',
    headers: {},
    query: {},
    params: {},
    cookies: {},
    body: {},
    ip: '127.0.0.1',
    ...reqOverrides,
  };
  req.get =
    req.get ||
    ((name: string) => {
      const lower = name.toLowerCase();
      const entry = Object.entries(req.headers || {}).find(([key]) => key.toLowerCase() === lower);
      return entry ? entry[1] : undefined;
    });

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
  return { req, res, next };
};

describe('remote-api-access-security-middleware demo fallback', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (mockStorageManager.get as any).mockResolvedValue(null);
    (mockSystemSettingsService.isAnywhereAccessEnabled as any).mockResolvedValue(false);
    (mockRemoteAccessService.validatePublicChatSession as any).mockReturnValue(null);
    (mockRemoteAccessService.resolveWorkspacePublicChatSession as any).mockReturnValue(null);
    (mockValidateAgentOrAglitApiKey as any).mockResolvedValue({ valid: true, source: 'agent' });
    (mockAgentManagementService.getAgent as any).mockResolvedValue({
      id: 'root-agent',
      remotePublicChatEnabled: false,
    });
  });

  it('allows demo fallback requests with workspaceId even when agent is not published', async () => {
    (mockGetResolvedAgentId as any).mockRejectedValue(new Error('no subdomain agent'));
    (mockStorageManager.get as any).mockResolvedValue({
      id: 'ws_demo_123',
      enabled: true,
      primaryAssistantAgentId: 'longitude-labs-agent',
    });

    const { req, res, next } = await invoke({
      path: '/chats',
      originalUrl: '/chats?workspaceId=ws_demo_123',
      headers: { host: 'u123456789ab.demo.aglit.ai' },
      query: { workspaceId: 'ws_demo_123' },
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.agentId).toBe('longitude-labs-agent');
    expect(res.status).not.toHaveBeenCalledWith(403);
  });

  it('allows demo fallback when original host is demo but forwarded host is backend target', async () => {
    (mockGetResolvedAgentId as any).mockRejectedValue(new Error('no subdomain agent'));
    (mockStorageManager.get as any).mockResolvedValue({
      id: 'ws_demo_123',
      enabled: true,
      primaryAssistantAgentId: 'longitude-labs-agent',
    });

    const { req, res, next } = await invoke({
      path: '/chats',
      originalUrl: '/chats?workspaceId=ws_demo_123',
      headers: {
        host: 'localhost:49218',
        'x-forwarded-host': 'localhost:49218',
        'x-aglit-original-host': 'u123456789ab.demo.aglit.ai',
      },
      query: { workspaceId: 'ws_demo_123' },
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.agentId).toBe('longitude-labs-agent');
    expect(res.status).not.toHaveBeenCalledWith(400);
    expect(res.status).not.toHaveBeenCalledWith(403);
  });

  it('prefers demo fallback for workspaceId on localhost when subdomain resolves non-public agent', async () => {
    (mockGetResolvedAgentId as any).mockResolvedValue('some-non-public-agent');
    (mockStorageManager.get as any).mockResolvedValue({
      id: 'ws_demo_123',
      enabled: true,
      primaryAssistantAgentId: 'longitude-labs-agent',
    });

    const { req, res, next } = await invoke({
      path: '/chats',
      originalUrl: '/chats?workspaceId=ws_demo_123',
      headers: {
        host: 'localhost:49218',
      },
      query: { workspaceId: 'ws_demo_123' },
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.agentId).toBe('longitude-labs-agent');
    expect(res.status).not.toHaveBeenCalledWith(403);
  });

  it('allows workspace-scoped root-agent overrides for bootstrap routes', async () => {
    (mockStorageManager.get as any).mockResolvedValue({
      id: 'ws_demo_123',
      enabled: true,
      primaryAssistantAgentId: 'longitude-labs-agent',
    });

    const { req, res, next } = await invoke({
      method: 'POST',
      path: '/tools/execute',
      originalUrl: '/tools/execute?agentId=root-agent&workspaceId=ws_demo_123',
      headers: { host: 'demo.aglit.ai' },
      query: {
        agentId: 'root-agent',
        workspaceId: 'ws_demo_123',
      },
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.agentId).toBe('root-agent');
    expect(res.status).not.toHaveBeenCalledWith(403);
  });

  it('treats workspace follow-up requests as workspace-scoped when recovered from session state', async () => {
    (mockRemoteAccessService.resolveWorkspacePublicChatSession as any).mockReturnValue({
      agentId: 'longitude-labs-agent',
      workspaceId: 'ws_demo_123',
      authMode: 'email',
      apiKey: null,
      authenticatedEmail: 'test@example.com',
      expiresAt: Date.now() + 60_000,
      cryptoEnabled: false,
      aglitAccess: {
        workspaceId: 'ws_demo_123',
      },
    });
    (mockAgentManagementService.getAgent as any).mockResolvedValue({
      id: 'longitude-labs-agent',
      remotePublicChatEnabled: false,
    });

    const { req, res, next } = await invoke({
      method: 'POST',
      path: '/tools/execute',
      originalUrl: '/tools/execute',
      headers: {
        host: 'anthropic.localhost:8788',
        'x-aglit-public-chat-session': 'workspace-session-1',
      },
      query: {},
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.query.workspaceId).toBe('ws_demo_123');
    expect(req.agentId).toBe('longitude-labs-agent');
    expect(res.status).not.toHaveBeenCalledWith(403);
  });

  it('still blocks unpublished agent when non-workspace agentId is explicitly provided', async () => {
    const { res, next } = await invoke({
      path: '/chats',
      originalUrl: '/chats?agentId=root-agent&workspaceId=ws_demo_123',
      headers: { host: 'demo.aglit.ai' },
      query: {
        agentId: 'root-agent',
        workspaceId: 'ws_demo_123',
      },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.body?.code).toBe('REMOTE_WORKSPACE_CHAT_DISABLED');
  });

  it('allows workspace-scoped primary assistant agentId when explicitly provided', async () => {
    (mockStorageManager.get as any).mockResolvedValue({
      id: 'ws_demo_123',
      enabled: true,
      primaryAssistantAgentId: 'longitude-labs-agent',
    });

    const { req, res, next } = await invoke({
      path: '/chats',
      originalUrl: '/chats?agentId=longitude-labs-agent&workspaceId=ws_demo_123',
      headers: { host: 'demo.aglit.ai' },
      query: {
        agentId: 'longitude-labs-agent',
        workspaceId: 'ws_demo_123',
      },
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.agentId).toBe('longitude-labs-agent');
    expect(res.status).not.toHaveBeenCalledWith(403);
  });

  it('does not allow demo fallback on non-demo hosts', async () => {
    (mockGetResolvedAgentId as any).mockRejectedValue(new Error('no subdomain agent'));

    const { res, next } = await invoke({
      originalUrl: '/?workspaceId=ws_demo_123',
      headers: { host: 'example.com' },
      query: { workspaceId: 'ws_demo_123' },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.body?.code).toBe('SUBDOMAIN_RESOLUTION_FAILED');
  });

  it('validates reference-scoped api keys on demo fallback routes', async () => {
    (mockGetResolvedAgentId as any).mockRejectedValue(new Error('no subdomain agent'));
    (mockStorageManager.get as any).mockResolvedValue({
      id: 'ws_demo_123',
      enabled: true,
      primaryAssistantAgentId: 'longitude-labs-agent',
    });
    (mockValidateAgentOrAglitApiKey as any).mockResolvedValue({
      valid: true,
      source: 'aglit_reference',
    });

    const { req, res, next } = await invoke({
      method: 'POST',
      path: '/chats/auth',
      originalUrl: '/chats/auth?workspaceId=ws_demo_123',
      headers: {
        host: 'u123456789ab.demo.aglit.ai',
        'x-api-key': 'sk_demo_reference_key',
      },
      query: { workspaceId: 'ws_demo_123' },
      body: { apiKey: 'sk_demo_reference_key' },
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.agentId).toBe('longitude-labs-agent');
    expect(mockValidateAgentOrAglitApiKey).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'longitude-labs-agent',
        apiKey: 'sk_demo_reference_key',
        expectedReferenceId: 'ws_demo_123',
      })
    );
    expect(res.status).not.toHaveBeenCalledWith(401);
  });

  it('rejects invalid reference-scoped api keys on demo fallback routes', async () => {
    (mockGetResolvedAgentId as any).mockRejectedValue(new Error('no subdomain agent'));
    (mockStorageManager.get as any).mockResolvedValue({
      id: 'ws_demo_123',
      enabled: true,
      primaryAssistantAgentId: 'longitude-labs-agent',
    });
    (mockValidateAgentOrAglitApiKey as any).mockResolvedValue({
      valid: false,
      source: null,
    });

    const { res, next } = await invoke({
      method: 'POST',
      path: '/chats/auth',
      originalUrl: '/chats/auth?workspaceId=ws_demo_123',
      headers: {
        host: 'u123456789ab.demo.aglit.ai',
        'x-api-key': 'sk_invalid_reference_key',
      },
      query: { workspaceId: 'ws_demo_123' },
      body: { apiKey: 'sk_invalid_reference_key' },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.body?.code).toBe('INVALID_API_KEY');
  });

  it('falls back to root-agent when the reference has no primary assistant configured', async () => {
    (mockGetResolvedAgentId as any).mockRejectedValue(new Error('no subdomain agent'));
    (mockStorageManager.get as any).mockResolvedValue({
      id: 'ws_demo_123',
      enabled: true,
    });

    const { req, next } = await invoke({
      path: '/chats',
      originalUrl: '/chats?workspaceId=ws_demo_123',
      headers: { host: 'localhost:49218' },
      query: { workspaceId: 'ws_demo_123' },
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.agentId).toBe('root-agent');
  });

  it('allows workspace-scoped root-agent overrides for create-chat session init', async () => {
    (mockGetResolvedAgentId as any).mockRejectedValue(new Error('no subdomain agent'));
    (mockStorageManager.get as any).mockResolvedValue({
      id: 'ws_demo_123',
      enabled: true,
      primaryAssistantAgentId: 'longitude-labs-agent',
    });
    (mockAgentManagementService.getAgent as any).mockResolvedValue({
      id: 'root-agent',
      remotePublicChatEnabled: true,
    });

    const { req, res, next } = await invoke({
      method: 'POST',
      path: '/chats/init',
      originalUrl: '/chats/init?workspaceId=ws_demo_123&agentId=root-agent',
      headers: { host: 'localhost:49218' },
      query: { workspaceId: 'ws_demo_123', agentId: 'root-agent' },
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.agentId).toBe('root-agent');
    expect(res.status).not.toHaveBeenCalledWith(403);
  });

  it('trusts workspace email sessions without a separate remote-user email header', async () => {
    (mockGetResolvedAgentId as any).mockRejectedValue(new Error('no subdomain agent'));
    (mockStorageManager.get as any).mockResolvedValue({
      id: 'ws_demo_123',
      enabled: true,
      primaryAssistantAgentId: 'longitude-labs-agent',
    });
    (mockAgentManagementService.getAgent as any).mockResolvedValue({
      id: 'root-agent',
      remotePublicChatEnabled: true,
    });
    (mockRemoteAccessService.validatePublicChatSession as any).mockReturnValue({
      authMode: 'email',
      authenticatedEmail: 'viewer@example.com',
      aglitAccess: {
        workspaceId: 'ws_demo_123',
      },
    });

    const { req, res, next } = await invoke({
      method: 'POST',
      path: '/tools/execute',
      originalUrl: '/tools/execute?workspaceId=ws_demo_123&agentId=root-agent',
      headers: { host: 'localhost:49218' },
      cookies: {
        aglit_public_chat_session: 'public_session_demo',
      },
      query: { workspaceId: 'ws_demo_123', agentId: 'root-agent' },
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.agentId).toBe('root-agent');
    expect(req.remoteUser).toEqual({ email: 'viewer@example.com' });
    expect(res.status).not.toHaveBeenCalledWith(401);
    expect(res.status).not.toHaveBeenCalledWith(403);
  });

  it('allows passive remote email headers for public chat routes', async () => {
    (mockGetResolvedAgentId as any).mockResolvedValue('root-agent-passive');
    (mockAgentManagementService.getAgent as any).mockResolvedValue({
      id: 'root-agent-passive',
      remotePublicChatEnabled: true,
    });

    const { next, res } = await invoke({
      path: '/chats',
      originalUrl: '/chats',
      headers: {
        host: 'localhost:49218',
        'x-cloudflare-oauth-email': 'viewer@example.com',
      },
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalledWith(403);
  });

  it('allows workspace-scoped chat listing when only the workspace public chat session is present', async () => {
    (mockGetResolvedAgentId as any).mockResolvedValue('aglit-lucas-agent');
    (mockAgentManagementService.getAgent as any).mockResolvedValue({
      id: 'aglit-lucas-agent',
      remotePublicChatEnabled: false,
    });

    const { next, req, res } = await invoke({
      path: '/chats',
      originalUrl: '/chats?publicChatSessionId=workspace:ws_demo_123',
      headers: {
        host: 'localhost:49218',
        'x-cloudflare-oauth-email': 'viewer@example.com',
        'x-aglit-auth-mode': 'oauth',
      },
      query: {
        publicChatSessionId: 'workspace:ws_demo_123',
      },
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(req.agentId).toBe('aglit-lucas-agent');
    expect(res.status).not.toHaveBeenCalledWith(403);
  });

  it('blocks non-user routes when remote-user auth artifacts are present', async () => {
    (mockGetResolvedAgentId as any).mockResolvedValue('root-agent-remote-auth');
    (mockAgentManagementService.getAgent as any).mockResolvedValue({
      id: 'root-agent-remote-auth',
      remotePublicChatEnabled: true,
    });

    const { next, res } = await invoke({
      path: '/chats',
      originalUrl: '/chats',
      headers: {
        host: 'localhost:49218',
        'x-cloudflare-oauth-email': 'viewer@example.com',
        authorization: 'Bearer test-token',
      },
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.body?.code).toBe('REMOTE_USER_NOT_ALLOWED');
  });
});
