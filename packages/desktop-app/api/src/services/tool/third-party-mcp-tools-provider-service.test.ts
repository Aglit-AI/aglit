/// <reference types="jest" />

import { ThirdPartyMcpToolsProviderService } from './third-party-mcp-tools-provider-service';

describe('ThirdPartyMcpToolsProviderService OAuth CX', () => {
  it('falls back to manual provider login URL when OAuth metadata is missing', async () => {
    const storageManager = {
      get: jest.fn().mockResolvedValue(undefined),
      put: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
    };

    const service = new ThirdPartyMcpToolsProviderService(storageManager as any);
    const openExternalAuthUrl = jest
      .spyOn(service as any, 'openExternalAuthUrl')
      .mockResolvedValue(undefined);

    const providerId = 'github-oauth-provider';
    (service as any).providers.set(providerId, {
      id: providerId,
      name: 'GitHub MCP',
      url: 'https://api.githubcopilot.com/mcp/',
      status: 'error',
      requiresAuth: true,
      authType: 'oauth',
      authConfig: {},
      errorMessage: 'not authorized by your organization',
      tools: [],
    });

    const result = await service.initiateOAuth(providerId);

    expect(result.authUrl).toBe('https://github.com/login');
    expect(result.state).toBeTruthy();
    expect(openExternalAuthUrl).toHaveBeenCalledWith('https://github.com/login');

    const provider = await service.getProvider(providerId);
    expect(provider?.status).toBe('authenticating');
    expect(provider?.pendingOAuthUrl).toBe('https://github.com/login');
    expect(String(provider?.errorMessage || '')).toContain('admin');
    expect(String(provider?.errorMessage || '')).toContain('p1_browser');
  });

  it('populates MCP displayName cleanly and still executes using upstream tool name', async () => {
    const storageManager = {
      get: jest.fn().mockResolvedValue(undefined),
      put: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
    };

    const service = new ThirdPartyMcpToolsProviderService(storageManager as any);
    const providerId = 'mcp-notion-com-mcp';

    (service as any).providers.set(providerId, {
      id: providerId,
      name: 'Notion MCP',
      url: 'https://mcp.notion.com/mcp',
      status: 'connected',
      requiresAuth: true,
      authType: 'oauth',
      tools: [
        {
          id: 'mcp_notion_create_page',
          name: 'create_page',
          displayName: 'create_page',
          normalizedName: 'create_page',
          description: 'Create a Notion page',
          categories: ['Desktop'],
          providerId: 'mcp-3p:mcpnotioncommcp',
          providerType: 'mcp',
          providerName: 'notion',
          inputSchema: { type: 'object' },
        },
      ],
    });

    const list = await service.listTools();
    expect(list).toHaveLength(1);
    expect(list[0].displayName).toBe('Create Page');
    expect(list[0].website).toBe('https://www.notion.so');
    expect(list[0].appIcon).toContain('google.com/s2/favicons');

    const attemptToolCall = jest.spyOn(service as any, 'attemptToolCall').mockResolvedValue({
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
    });

    await service.executeTool(providerId, list[0].id, { title: 'Hello' });
    expect(attemptToolCall).toHaveBeenCalledWith(expect.anything(), 'create_page', {
      title: 'Hello',
    });
  });
});
