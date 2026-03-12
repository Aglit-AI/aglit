/// <reference types="jest" />

import { McpTool } from './mcp-tool';

const createTool = (overrides: Partial<any>) => {
  const tool = new McpTool();
  (tool as any).toolsProviderService = {
    addProvider: jest.fn(),
    getProvider: jest.fn(),
    initiateOAuth: jest.fn(),
    ...(overrides || {}),
  };
  return tool;
};

describe('McpTool OAuth CX', () => {
  it('returns needsUserAction guidance when integrate requires manual/admin OAuth action', async () => {
    const provider = {
      id: 'mcp-3p-slack',
      name: 'Slack MCP',
      status: 'authenticating',
      requiresAuth: true,
      authType: 'oauth',
      pendingOAuthUrl: 'https://slack.com/signin',
      errorMessage:
        'OAuth for Slack appears blocked by workspace admin policy. Ask your admin to approve.',
      tools: [],
    };

    const tool = createTool({
      addProvider: jest.fn().mockResolvedValue(provider),
      getProvider: jest.fn().mockResolvedValue(provider),
      initiateOAuth: jest.fn().mockResolvedValue({
        authUrl: 'https://slack.com/signin',
        state: 'oauth-state',
      }),
    });

    const result = await tool.execute(
      {
        action: 'integrate',
        name: 'Slack MCP',
        url: 'https://mcp.slack.com',
      } as any,
      { agentId: 'root-agent', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    const payload = (result as any)?._meta?.result;
    expect(payload?.needsUserAction).toBe(true);
    expect(payload?.reason).toBe('admin_action_required');
    expect(payload?.ready).toBe(false);
    expect(payload?.oauthUrl).toBe('https://slack.com/signin');
    expect(payload?.browserFallbackHint).toContain('p1_browser');
    expect(payload?.nextStepHint).toContain('p1_browser');
    expect(String((result as any).content?.[0]?.text || '')).toContain('OAuth sign-in was opened');
  });

  it('returns oauth_required guidance for explicit oauth action', async () => {
    const provider = {
      id: 'mcp-3p-github',
      name: 'GitHub MCP',
      status: 'authenticating',
      requiresAuth: true,
      authType: 'oauth',
      pendingOAuthUrl: 'https://github.com/login',
      errorMessage: '',
      tools: [],
    };

    const tool = createTool({
      initiateOAuth: jest.fn().mockResolvedValue({
        authUrl: 'https://github.com/login',
        state: 'oauth-state',
      }),
      getProvider: jest.fn().mockResolvedValue(provider),
    });

    const result = await tool.execute(
      {
        action: 'oauth',
        providerId: provider.id,
      } as any,
      { agentId: 'root-agent', sessionId: 'session-2' } as any
    );

    expect(result.isError).toBe(false);
    const payload = (result as any)?._meta?.result;
    expect(payload?.needsUserAction).toBe(true);
    expect(payload?.reason).toBe('oauth_required');
    expect(payload?.ready).toBe(false);
    expect(payload?.oauthUrl).toBe('https://github.com/login');
    expect(payload?.nextStepHint).toContain('p1_browser');
  });
});
