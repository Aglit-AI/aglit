import fetch from 'node-fetch';
import { DEFAULT_DESKTOP_APP_PROFILE_IDS } from '@aglit-ai/types';

const SERVER_PORT = process.env.SERVER_PORT || process.env.PORT || '49117';
const API_BASE = process.env.AGLIT_TEST_BASE_URL || `http://localhost:${SERVER_PORT}`;

const randomId = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

interface ToolResultPayload {
  result?: {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
  };
}

async function createAgent(agentId: string, profileId: string) {
  const response = await fetch(`${API_BASE}/agents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: agentId,
      name: 'Desktop Security Test Agent',
      systemPrompt: 'Used by desktop security allow-list tests.',
      categories: ['Testing'],
      toolIds: ['p1_desktop_app', 'p1_app_list_notes'],
      securityConfig: {
        desktopAppProfileId: profileId,
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`Failed to create agent: ${response.status} ${await response.text()}`);
  }
}

async function deleteAgent(agentId: string) {
  await fetch(`${API_BASE}/agents/${agentId}`, { method: 'DELETE' }).catch(() => {});
}

async function executeTool(
  agentId: string,
  sessionId: string,
  toolName: string,
  args: Record<string, unknown>
): Promise<ToolResultPayload> {
  const response = await fetch(`${API_BASE}/agents/${agentId}/tools/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `${toolName}-${Date.now()}`,
      params: {
        name: toolName,
        arguments: args,
      },
      _meta: {
        sessionId,
        conversationSessionId: sessionId,
        stream: false,
        agentVersion: 'latest',
      },
    }),
  });

  if (!response.ok) {
    throw new Error(`Tool execution failed with HTTP ${response.status}: ${await response.text()}`);
  }

  return (await response.json()) as ToolResultPayload;
}

describe('Desktop allow-list security', () => {
  const agentId = randomId('crypto-agent');
  // Use 'hidden' to prevent tests from appearing in recent conversations
  const sessionId = 'hidden';
  const restrictedProfileId = DEFAULT_DESKTOP_APP_PROFILE_IDS.BROWSER_ONLY;

  afterAll(async () => {
    if (agentId) {
      await deleteAgent(agentId);
    }
  });

  it('blocks restricted agents from unauthorized desktop tools', async () => {
    await createAgent(agentId, restrictedProfileId);

    const unauthorizedDesktop = await executeTool(agentId, sessionId, 'p1_desktop_app', {
      action: 'open',
      appId: 'com.apple.Notes',
      waitForLaunch: false,
    });
    expect(unauthorizedDesktop.result?.isError).toBe(true);
    const desktopMessage = unauthorizedDesktop.result?.content?.[0]?.text || '';
    expect(desktopMessage).toMatch(/App access blocked/i);
    expect(desktopMessage).toMatch(/com\.apple\.Notes/);

    const unauthorizedAppleTool = await executeTool(agentId, sessionId, 'p1_app_list_notes', {});
    expect(unauthorizedAppleTool.result?.isError).toBe(true);
    const appleMessage = unauthorizedAppleTool.result?.content?.[0]?.text || '';
    expect(appleMessage).toMatch(/App access blocked/i);
    expect(appleMessage).toMatch(/com\.apple\.Notes/);
  });
});
