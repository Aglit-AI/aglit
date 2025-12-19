import { jest } from '@jest/globals';

jest.mock('../config/api', () => ({
  getApiBaseUrl: () => 'https://example.com',
  getPublicChatApiKey: () => null,
  getRemoteSessionId: () => null,
  getRemoteSessionToken: () => null,
  getRemoteUserAuthHeaders: () => ({}),
}));

import { ChatAPI } from './chat-api';

type MockResponseOptions = {
  status: number;
  body: any;
  contentType?: string;
  statusText?: string;
};

const createMockResponse = (options: MockResponseOptions) => {
  const contentType = options.contentType ?? 'application/json; charset=utf-8';
  const bodyText = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);

  return {
    ok: options.status >= 200 && options.status < 300,
    status: options.status,
    statusText: options.statusText ?? '',
    headers: {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null),
    },
    text: async () => bodyText,
  } as any;
};

describe('ChatAPI.checkAuth', () => {
  beforeEach(() => {
    (window as any).__API_BASE_URL__ = 'https://example.com';
    (window as any).__AGLIT_REMOTE_USER_TOKEN__ = 'test-token';
  });

  test('public-remote: maps 401 to requiresApiKey=true', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 401,
        statusText: 'Unauthorized',
        body: { authenticated: false, requiresApiKey: true },
      })
    );

    const api = new ChatAPI({ context: 'public-remote', agentId: 'agent-123' });
    await expect(api.checkAuth()).resolves.toEqual({
      authenticated: false,
      requiresApiKey: true,
    });
  });

  test('user-remote: does not treat 401 as API key required', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      createMockResponse({
        status: 401,
        statusText: 'Unauthorized',
        body: { error: 'auth_required', message: 'Sign in required' },
      })
    );

    const api = new ChatAPI({ context: 'user-remote', agentId: 'agent-123' });
    await expect(api.checkAuth()).rejects.toHaveProperty('status', 401);
  });
});
