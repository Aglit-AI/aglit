/// <reference types="jest" />
/**
 * provider-request-handler.shortcut.test.ts
 *
 * Unit tests for shortcut resolution + spoken overview execution.
 */

jest.mock('./handlers/reconnect-handler', () => ({
  handleReconnection: jest.fn().mockResolvedValue(false),
}));

jest.mock('../chat/chat-orchestrator-service', () => ({
  broadcastToSubscribers: jest.fn(),
  clearFinalizedFlag: jest.fn(),
  emitEventToSession: jest.fn(),
  getActiveProviderInvocations: jest.fn(() => []),
  registerProviderInvocation: jest.fn(),
  recordSessionActivity: jest.fn(),
  resumePausedSession: jest.fn().mockResolvedValue({ resumed: false }),
  setSessionAutoApproveTools: jest.fn(),
  unregisterProviderInvocation: jest.fn(),
}));

jest.mock('../chat/chat-history-service', () => ({
  appendSessionContext: jest.fn((base: string | undefined, context: string | null) => {
    if (!context) {
      return base;
    }
    if (!base || base.trim().length === 0) {
      return context;
    }
    return `${base}\n${context}`;
  }),
}));

jest.mock('../tool/local-tools-provider-service', () => ({
  LocalToolsProviderService: class {
    async getProviderDescriptors() {
      return [];
    }
    async listTools() {
      return [];
    }
    async executeTool() {
      throw new Error('LocalToolsProviderService not used in this test');
    }
  },
}));

jest.mock('../tool/first-party-tools-provider-service', () => ({
  FirstPartyToolsProviderService: class {
    async getProviderDescriptors() {
      return [];
    }
    async listTools() {
      return [];
    }
    async executeTool() {
      throw new Error('FirstPartyToolsProviderService not used in this test');
    }
    injectToolsProviderService() {}
  },
}));

jest.mock('../tool/third-party-mcp-tools-provider-service', () => ({
  ThirdPartyMcpToolsProviderService: class {
    async getProviderDescriptors() {
      return [];
    }
    async listTools() {
      return [];
    }
    async executeTool() {
      throw new Error('ThirdPartyMcpToolsProviderService not used in this test');
    }
  },
}));

jest.mock('../agent/agent-management-service', () => ({
  AgentManagementService: class {},
}));

jest.mock('../tool/tool-execution-streaming-interceptor', () => ({
  ToolExecutionStreamingInterceptor: class {
    async onBeforeToolExecution() {}
    async onToolExecutionComplete(_toolId: string, result: any) {
      return result;
    }
  },
}));

jest.mock('../../middleware/csrf-middleware', () => ({
  csrfMiddleware: (_req: any, _res: any, next?: () => void) => {
    if (typeof next === 'function') {
      next();
    }
  },
}));

import fs from 'fs';
import os from 'os';
import path from 'path';

import type { AgentConfig } from '@aglit-ai/types';

import { BaseRouter } from '../../utils/base-router';
import { createProviderRequestHandler } from './provider-request-handler';
import type {
  ProviderDescriptor,
  ProviderTool,
  ToolProviderAdapter,
} from '../tool/tool-provider-types';
import { ToolsProviderService } from '../tool/tools-provider-service';
import { ToolMatchingService } from '../tool/tool-matching-service';

class StubAdapter implements ToolProviderAdapter {
  constructor(
    private readonly tools: ProviderTool[],
    private readonly descriptor: ProviderDescriptor
  ) {}

  injectToolsProviderService(): void {}

  async getProviderDescriptors(): Promise<ProviderDescriptor[]> {
    return [this.descriptor];
  }

  async listTools(): Promise<ProviderTool[]> {
    return this.tools;
  }

  async executeTool(): Promise<any> {
    throw new Error('StubAdapter.executeTool should not be called in this test.');
  }
}

const createToolsProviderService = (tools: ProviderTool[]) => {
  const firstPartyAdapter = new StubAdapter([], {
    id: 'p1',
    displayName: 'First Party',
    originalId: 'p1',
    type: 'first-party',
  });
  const localAdapter = new StubAdapter(tools, {
    id: 'custom',
    displayName: 'Custom',
    originalId: 'custom',
    type: 'local',
  });
  const thirdPartyAdapter = new StubAdapter([], {
    id: 'mcp',
    displayName: 'Third Party',
    originalId: 'mcp',
    type: 'third-party',
  });

  const streamingInterceptor = {
    onBeforeToolExecution: jest.fn().mockResolvedValue(undefined),
    onToolExecutionComplete: jest
      .fn()
      .mockImplementation(async (_toolId: string, result: any) => result),
  };

  const toolMatchingService = new ToolMatchingService(undefined as any);

  return new ToolsProviderService(
    firstPartyAdapter as any,
    localAdapter as any,
    thirdPartyAdapter as any,
    {} as any,
    streamingInterceptor as any,
    undefined,
    undefined,
    undefined,
    toolMatchingService
  );
};

const createTestAgentConfig = (
  toolId: string,
  sampleUtterances: string[],
  spokenOverview: string
) =>
  ({
    id: 'agent-test',
    name: 'Shortcut Test Agent',
    providerSettings: {
      chatProvider: 'codex',
      chatModel: 'gpt-4o-mini',
    },
    toolIds: ['p1_avatar', toolId],
    toolIdToAgentSpecificToolContext: {
      [toolId]: {
        sampleUtterances,
        spokenOverview,
      },
    },
    memoryEnabled: false,
  }) as AgentConfig;

const createTestResponse = () => {
  const writes: string[] = [];
  const res: {
    headersSent: boolean;
    writableEnded: boolean;
    setHeader: jest.Mock;
    write: jest.Mock;
    end: jest.Mock;
  } = {
    headersSent: false,
    writableEnded: false,
    setHeader: jest.fn(),
    write: jest.fn((chunk: string) => {
      writes.push(chunk);
      return true;
    }),
    end: jest.fn(),
  };
  res.end.mockImplementation(() => {
    res.writableEnded = true;
  });
  return { res: res as any, writes };
};

const createHandler = (
  agentConfig: AgentConfig,
  toolsProviderService: ToolsProviderService,
  overrides?: {
    agentManagementService?: Record<string, unknown>;
    sessionOrchestratorService?: Record<string, unknown>;
    toolApprovalService?: Record<string, unknown>;
    sessionTodoService?: Record<string, unknown>;
    pendingUserMessageService?: Record<string, unknown>;
  }
) => {
  const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-shortcut-'));

  const defaultAgentManagementService = {
    getAgent: jest.fn().mockResolvedValue(agentConfig),
  };
  const defaultToolApprovalService = {
    listPendingApprovalsForSession: jest.fn(() => []),
  };

  const defaultSessionTodoService = {
    list: jest.fn().mockResolvedValue([]),
    getSummary: jest.fn().mockResolvedValue({ pending: 0, completed: 0, queued: 0, total: 0 }),
    claimNextPending: jest.fn().mockResolvedValue(null),
    markCompleted: jest.fn(),
    markPending: jest.fn(),
  };

  const defaultPendingUserMessageService = {
    consumePending: jest.fn().mockReturnValue(null),
    tryDeliverToWaiter: jest.fn().mockReturnValue(false),
    queue: jest.fn(),
    hasPending: jest.fn().mockReturnValue(false),
  };

  const deps = {
    agentManagementService: {
      ...defaultAgentManagementService,
      ...(overrides?.agentManagementService ?? {}),
    },
    sessionOrchestratorService: {
      startInvocation: jest.fn(),
      getAdapter: jest.fn(() => ({})),
      handleStreamEvent: jest.fn(),
      ...(overrides?.sessionOrchestratorService ?? {}),
    },
    storageManager: {
      get: jest.fn((namespace: string, key: string) => {
        if (namespace === 'agents' && key === 'list') {
          return [];
        }
        return null;
      }),
      getFullFilePath: (segments: string[]) => path.join(storageRoot, ...segments),
    },
    toolApprovalService: {
      ...defaultToolApprovalService,
      ...(overrides?.toolApprovalService ?? {}),
    },
    toolsProviderService,
    apiKeyService: {
      validateApiKey: jest.fn().mockResolvedValue(true),
    },
    liveStreamStateService: {} as any,
    liveStreamEventStore: {} as any,
    sessionTodoService: {
      ...defaultSessionTodoService,
      ...(overrides?.sessionTodoService ?? {}),
    },
    pendingUserMessageService: {
      ...defaultPendingUserMessageService,
      ...(overrides?.pendingUserMessageService ?? {}),
    },
    systemSettingsService: {
      getSettings: jest.fn().mockResolvedValue({
        providerSettings: {
          chatProvider: 'codex',
          chatModel: 'gpt-4o-mini',
          visionProvider: 'codex',
          visionModel: 'gpt-4o-mini',
        },
      }),
    },
  };

  const handler = createProviderRequestHandler(deps as any).handler;
  return {
    handler,
    storageRoot,
    sessionOrchestratorService: deps.sessionOrchestratorService,
    pendingUserMessageService: deps.pendingUserMessageService,
  };
};

describe('ProviderRequestHandler shortcut matching', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('triggers speech and tool execution on case-insensitive shortcut match', async () => {
    const toolId = 'custom_start_local_dev';
    const spokenOverview = 'Starting local dev now.';
    const tool: ProviderTool = {
      id: toolId,
      name: toolId,
      providerId: 'custom',
      providerName: 'Custom',
      providerType: 'local',
      displayName: 'Start Local Dev',
      description: 'Starts local dev.',
      sampleUtterances: ['Start local dev'],
      inputSchema: { type: 'object', properties: {} },
    };
    const toolsProviderService = createToolsProviderService([tool]);
    const agentConfig = createTestAgentConfig(toolId, ['Start local dev'], spokenOverview);
    const { handler, storageRoot } = createHandler(agentConfig, toolsProviderService);

    const apiSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false, content: [] } } });

    const { res } = createTestResponse();
    const req = {
      params: { agentId: agentConfig.id },
      body: {
        query: 'START LOCAL DEV',
        sessionId: 'session-1',
      },
      headers: {},
    };

    await handler(req as any, res);

    expect(apiSpy).toHaveBeenCalledTimes(2);
    const [speakCall, toolCall] = apiSpy.mock.calls;
    expect(speakCall[0].body.params.name).toBe('p1_avatar');
    expect(speakCall[0].body.params.arguments.text).toBe(spokenOverview);
    expect(toolCall[0].body.params.name).toBe(toolId);
    expect(toolCall[0].body.params.arguments.x_aglit_ai_tool_reason).toContain(
      'Using Start Local Dev'
    );

    fs.rmSync(storageRoot, { recursive: true, force: true });
  });

  it('triggers speech and tool execution on fuzzy shortcut match', async () => {
    const toolId = 'custom_start_local_dev';
    const spokenOverview = 'Starting local dev now.';
    const tool: ProviderTool = {
      id: toolId,
      name: toolId,
      providerId: 'custom',
      providerName: 'Custom',
      providerType: 'local',
      displayName: 'Start Local Dev',
      description: 'Starts local dev.',
      sampleUtterances: ['Start local dev'],
      inputSchema: { type: 'object', properties: {} },
    };
    const toolsProviderService = createToolsProviderService([tool]);
    const agentConfig = createTestAgentConfig(toolId, ['Start local dev'], spokenOverview);
    const { handler, storageRoot } = createHandler(agentConfig, toolsProviderService);

    const apiSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false, content: [] } } });

    const { res } = createTestResponse();
    const req = {
      params: { agentId: agentConfig.id },
      body: {
        query: 'start local devv',
        sessionId: 'session-2',
      },
      headers: {},
    };

    await handler(req as any, res);

    expect(apiSpy).toHaveBeenCalledTimes(2);
    const [, toolCall] = apiSpy.mock.calls;
    expect(toolCall[0].body.params.name).toBe(toolId);
    expect(toolCall[0].body.params.arguments.x_aglit_ai_tool_reason).toContain(
      'Using Start Local Dev'
    );

    fs.rmSync(storageRoot, { recursive: true, force: true });
  });

  it('skips LLM follow-up when disableLLMFollowUp is set', async () => {
    const toolId = 'custom_time';
    const tool: ProviderTool = {
      id: toolId,
      name: toolId,
      providerId: 'custom',
      providerName: 'Custom',
      providerType: 'local',
      displayName: 'Time Tool',
      description: 'Reports the time.',
      sampleUtterances: [{ utterance: 'what time is it', disableLLMFollowUp: true }],
      inputSchema: { type: 'object', properties: {} },
    };
    const toolsProviderService = createToolsProviderService([tool]);
    const agentConfig = {
      id: 'agent-test',
      name: 'Shortcut Test Agent',
      providerSettings: {
        chatProvider: 'codex',
        chatModel: 'gpt-4o-mini',
      },
      toolIds: [toolId],
      toolIdToAgentSpecificToolContext: {},
      memoryEnabled: false,
    } as AgentConfig;
    const { handler, storageRoot, sessionOrchestratorService } = createHandler(
      agentConfig,
      toolsProviderService
    );

    const apiSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false, content: [] } } });

    const { res, writes } = createTestResponse();
    const req = {
      params: { agentId: agentConfig.id },
      body: {
        query: 'what time is it',
        sessionId: 'session-3',
      },
      headers: {},
    };

    await handler(req as any, res);

    expect(apiSpy).toHaveBeenCalledTimes(1);
    expect(sessionOrchestratorService.startInvocation).not.toHaveBeenCalled();
    expect(
      writes.some(line => line.includes('"session_stop"') && line.includes('sample_utterance'))
    ).toBe(true);

    fs.rmSync(storageRoot, { recursive: true, force: true });
  });

  it('locks existing sessions to the conversation provider and ignores request provider drift', async () => {
    const toolsProviderService = createToolsProviderService([]);
    const agentConfig = {
      id: 'agent-test',
      name: 'Provider Lock Agent',
      providerSettings: {
        chatProvider: 'codex',
        chatModel: 'gpt-4o-mini',
      },
      toolIds: [],
      toolIdToAgentSpecificToolContext: {},
      memoryEnabled: false,
    } as AgentConfig;

    const { handler, storageRoot } = createHandler(agentConfig, toolsProviderService);

    const sessionId = 'session-provider-lock-1';
    const sessionPath = path.join(storageRoot, 'agents', agentConfig.id, 'sessions', sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(sessionPath, 'conversation.jsonl'),
      `${JSON.stringify({
        role: 'assistant',
        content: 'Existing response',
        timestamp: new Date().toISOString(),
        metadata: {
          provider: 'codex',
          mode: 'one-shot',
        },
      })}\n`,
      'utf-8'
    );
    fs.writeFileSync(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(
        {
          providerSettings: {
            chatProvider: 'claude',
            chatModel: 'gpt-5.3-codex',
          },
          providerSource: 'session',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      'utf-8'
    );

    const { res } = createTestResponse();
    const req = {
      params: { agentId: agentConfig.id },
      body: {
        query: 'continue from the previous work',
        sessionId,
        provider: 'claude',
        model: 'claude-3-7-sonnet',
        prewarm: true,
      },
      headers: {},
    };

    await handler(req as any, res);

    expect(res.end).toHaveBeenCalled();

    const persisted = JSON.parse(
      fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf-8')
    ) as {
      providerSettings?: {
        chatProvider?: string;
        chatModel?: string;
      };
    };
    expect(persisted.providerSettings?.chatProvider).toBe('codex');
    expect(persisted.providerSettings?.chatModel).toBe('gpt-5.3-codex');

    fs.rmSync(storageRoot, { recursive: true, force: true });
  });

  it('handles pending-approval message resolution without losing service context', async () => {
    const toolsProviderService = createToolsProviderService([]);
    const agentConfig = {
      id: 'agent-test',
      name: 'Approval Resolution Agent',
      providerSettings: {
        chatProvider: 'codex',
        chatModel: 'gpt-4o-mini',
      },
      toolIds: [],
      toolIdToAgentSpecificToolContext: {},
      memoryEnabled: false,
    } as AgentConfig;

    const agentManagementService = {
      marker: 'agent-service',
      getAgent: jest.fn().mockResolvedValue(agentConfig),
      async resolvePendingApprovalFromUserMessage(_args: { sessionId: string; message: string }) {
        // Regression guard: this method relies on instance state in production.
        if ((this as { marker?: string }).marker !== 'agent-service') {
          throw new Error('Service context lost');
        }
        return {
          handled: true,
          success: true,
          action: 'reject' as const,
          reason: 'User rejected via message',
        };
      },
    };

    const sessionTodoService = {
      list: jest.fn().mockResolvedValue([]),
      getSummary: jest.fn().mockResolvedValue({ pending: 0, completed: 0, queued: 0, total: 0 }),
      claimNextPending: jest.fn().mockResolvedValue(null),
      markCompleted: jest.fn(),
      markPending: jest.fn(),
    };

    const { handler, storageRoot, pendingUserMessageService } = createHandler(
      agentConfig,
      toolsProviderService,
      {
        agentManagementService,
        toolApprovalService: {
          listPendingApprovalsForSession: jest.fn(() => [{ id: 'pending-1' }]),
        },
        sessionTodoService,
      }
    );

    const { res, writes } = createTestResponse();
    const req = {
      params: { agentId: agentConfig.id },
      body: {
        query: 'nope',
        sessionId: 'session-approval-1',
      },
      headers: {},
    };

    await handler(req as any, res);

    expect(res.end).toHaveBeenCalled();
    expect(writes.some(line => line.includes('"type":"approval_message_handled"'))).toBe(true);
    expect(writes.some(line => line.includes('"type":"session_stop"'))).toBe(true);
    expect(sessionTodoService.markPending).not.toHaveBeenCalled();
    expect(pendingUserMessageService.queue).toHaveBeenCalledWith('session-approval-1', 'nope', {
      displayMessage: 'nope',
      source: 'tool_rejection_reason',
    });

    fs.rmSync(storageRoot, { recursive: true, force: true });
  });
});
