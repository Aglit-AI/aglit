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

  const localToolsProvider = {
    findCustomTool: async () => ({
      id: 'custom_test_tool',
      tool: {
        body: {
          filePath: 'main.sh',
        },
      },
    }),
  };

  const storageManager = {
    get: async () => null,
    put: async () => undefined,
    userDataPath: toolDir,
  };

  const systemSettingsService = {
    getSetting: async (key: string) =>
      key === 'agentLearningToolFixResponse' ? mockResponse : undefined,
  };

  return new AgentLearningService(
    agentService as any,
    chatHistoryService as any,
    toolsProviderService as any,
    localToolsProvider as any,
    storageManager as any,
    undefined,
    undefined,
    systemSettingsService as any
  );
};

describe('AgentLearningService', () => {
  it('updates a custom tool entrypoint after a failure using a mock response', async () => {
    const toolDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-tool-'));
    const entryPath = path.join(toolDir, 'main.sh');
    await fs.writeFile(entryPath, '#!/bin/bash\necho "FAIL"\nexit 1\n', 'utf-8');

    const expectedContent = '#!/bin/bash\necho "FIXED_OK"';
    const mockResponse = JSON.stringify({
      action: 'update',
      updatedContent: expectedContent,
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
    expect(updated).toBe(`${expectedContent}\n`);
  });
});
