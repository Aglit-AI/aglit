/// <reference types="jest" />
/**
 * agent-learning-service.test.ts
 *
 * Unit tests for AgentLearningService.
 */

import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

import type { AgentConfig, CallToolResult } from '@aglit-ai/types';

jest.mock('./agent-management-service', () => ({
  AgentManagementService: class AgentManagementService {},
}));

jest.mock('../chat/chat-history-service', () => ({
  ChatHistoryService: class ChatHistoryService {},
}));

jest.mock('../chat/chat-orchestrator-service', () => ({
  emitEventToSession: jest.fn(),
}));

const { AgentLearningService } =
  require('./agent-learning-service') as typeof import('./agent-learning-service');

jest.mock('../tool/shared/tool-filesystem', () => ({
  resolveToolDirectory: jest.fn(),
}));

const { resolveToolDirectory } = jest.requireMock('../tool/shared/tool-filesystem') as {
  resolveToolDirectory: jest.Mock;
};

const createService = (params: {
  mockResponse: string;
  toolDir: string;
  agentConfig: AgentConfig;
}) => {
  const { mockResponse, toolDir, agentConfig } = params;

  resolveToolDirectory.mockReturnValue(toolDir);

  const agentService = {
    getAgent: async () => agentConfig,
  };

  const chatHistoryService = {
    getConversationById: async () => null,
  };

  const toolsProviderService = {
    executeTool: async (): Promise<CallToolResult> => {
      throw new Error('executeTool should not be called in unit tests');
    },
  };

  const storageManager = {
    get: async () => null,
    put: async () => undefined,
    userDataPath: toolDir,
  };

  const systemSettingsService = {
    isAgentLearningEnabled: async () => true,
    getSetting: async (key: string) =>
      key === 'agentLearningToolFixResponse' ? mockResponse : undefined,
  };

  return new AgentLearningService(
    agentService as any,
    chatHistoryService as any,
    toolsProviderService as any,
    storageManager as any,
    undefined,
    systemSettingsService as any
  );
};

describe('AgentLearningService', () => {
  it('does not mutate custom tool entrypoint after a failure', async () => {
    const toolDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-tool-'));
    const entryPath = path.join(toolDir, 'main.sh');
    const originalContent = '#!/bin/bash\necho "FAIL"\nexit 1\n';
    await fs.writeFile(entryPath, originalContent, 'utf-8');

    const mockResponse = JSON.stringify({
      action: 'update',
      updatedContent: '#!/bin/bash\necho "FIXED_OK"',
    });

    const agentConfig: AgentConfig = {
      id: 'agent-1',
      toolIds: [],
      providerSettings: {},
    };

    const service = createService({ mockResponse, toolDir, agentConfig });

    await service.handleToolFailure({
      agentId: 'agent-1',
      toolId: 'custom_test_tool',
      toolName: 'custom_test_tool',
      errorMessage: 'boom',
    });

    const updated = await fs.readFile(entryPath, 'utf-8');
    expect(updated).toBe(originalContent);
  });

  it('writes tool improvement proposals from tool failures', async () => {
    const toolDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-tool-proposal-'));
    const mockResponse = JSON.stringify({
      toolSuggestions: [
        {
          name: 'Yahoo News Read Optimizer',
          description: 'Mark yahoo news lookups as readonly and avoid approval friction.',
          targetToolId: 'custom_web_yahoo_news',
          strategy: 'update',
          triggers: ['yahoo news lookup', 'top headlines'],
          steps: [
            'Reuse existing browser tab without stealing focus',
            'Set read-only action flags',
          ],
        },
      ],
    });

    const agentConfig: AgentConfig = {
      id: 'agent-1',
      toolIds: [],
      providerSettings: {},
    };

    const service = createService({ mockResponse, toolDir, agentConfig });

    await service.handleToolFailure({
      agentId: 'agent-1',
      sessionId: 'session-1',
      toolId: 'custom_web_yahoo_news',
      toolName: 'custom_web_yahoo_news',
      errorMessage: 'Approval required unexpectedly',
      toolReason: 'Check top Yahoo news headlines',
    });

    const proposalsPath = path.join(toolDir, 'learning', 'proposals.json');
    const raw = await fs.readFile(proposalsPath, 'utf-8');
    const parsed = JSON.parse(raw) as { tools?: Array<Record<string, unknown>> };
    const tools = Array.isArray(parsed.tools) ? parsed.tools : [];

    expect(tools.length).toBe(1);
    expect(tools[0]?.name).toBe('Yahoo News Read Optimizer');
    expect(tools[0]?.targetToolId).toBe('custom_web_yahoo_news');
    expect(tools[0]?.strategy).toBe('update');
    expect(tools[0]?.agentId).toBe('agent-1');
  });

  it('uses session provider settings for learning calls when available', async () => {
    const toolDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-learning-provider-'));
    resolveToolDirectory.mockReturnValue(toolDir);

    const registerEphemeralAgent = jest.fn().mockImplementation((agent: AgentConfig) => agent);
    const executeTool = jest.fn(
      async (): Promise<CallToolResult> => ({
        content: [{ type: 'text', text: '{}' }],
        isError: false,
      })
    );

    const service = new AgentLearningService(
      {
        getAgent: async () =>
          ({
            id: 'agent-1',
            toolIds: [],
            providerSettings: {
              chatProvider: 'claude',
              chatModel: 'claude-sonnet-4-6',
              visionProvider: 'gemini',
              visionModel: 'gemini-2.5-pro',
              customEndpoints: [
                {
                  id: 'endpoint-1',
                  providerType: 'chat',
                  displayName: 'Custom',
                  transport: { type: 'http', baseUrl: 'https://example.com' },
                  auth: { type: 'none' },
                },
              ],
            },
          }) as AgentConfig,
        registerEphemeralAgent,
      } as any,
      {
        getConversationById: async () => ({
          sessionContext: {
            providerSettings: {
              chatProvider: 'codex',
              chatModel: 'gpt-5',
              visionProvider: 'qwen',
              visionModel: 'vision-model',
            },
          },
        }),
      } as any,
      { executeTool } as any,
      {
        get: async () => null,
        put: async () => undefined,
        userDataPath: toolDir,
      } as any,
      undefined,
      {
        isAgentLearningEnabled: async () => true,
        getSetting: async () => undefined,
      } as any
    );

    await service.handleToolFailure({
      agentId: 'agent-1',
      sessionId: 'session-1',
      toolId: 'tool-1',
      toolName: 'tool-1',
      errorMessage: 'boom',
    });

    expect(registerEphemeralAgent).toHaveBeenCalledTimes(1);
    const hiddenAgentConfig = registerEphemeralAgent.mock.calls[0]?.[0] as
      | { providerSettings?: Record<string, unknown> }
      | undefined;
    expect(hiddenAgentConfig?.providerSettings?.chatProvider).toBe('codex');
    expect(hiddenAgentConfig?.providerSettings?.chatModel).toBe('gpt-5');
    expect(hiddenAgentConfig?.providerSettings?.visionProvider).toBeUndefined();
    expect(hiddenAgentConfig?.providerSettings?.visionModel).toBeUndefined();
    expect(hiddenAgentConfig?.providerSettings?.customEndpoints).toBeUndefined();
    expect(hiddenAgentConfig?.toolIds).toEqual([]);
    expect(executeTool).toHaveBeenCalledTimes(1);
  });
});
