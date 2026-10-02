/// <reference types="jest" />
import 'reflect-metadata';
import { ReadableStream, TransformStream, WritableStream } from 'stream/web';
import { MessageChannel, MessagePort } from 'worker_threads';

// Undici expects WHATWG streams in the global scope during module initialization.
if (!(globalThis as any).ReadableStream) {
  (globalThis as any).ReadableStream = ReadableStream;
}
if (!(globalThis as any).WritableStream) {
  (globalThis as any).WritableStream = WritableStream;
}
if (!(globalThis as any).TransformStream) {
  (globalThis as any).TransformStream = TransformStream;
}
if (!(globalThis as any).MessagePort) {
  (globalThis as any).MessagePort = MessagePort;
}
if (!(globalThis as any).MessageChannel) {
  (globalThis as any).MessageChannel = MessageChannel;
}

// Mock dependencies BEFORE imports to avoid loading ESM modules that Jest can't parse
jest.mock('./third-party-mcp-tools-provider-service', () => ({
  ThirdPartyMcpToolsProviderService: jest.fn().mockImplementation(() => ({
    getProviderDescriptors: jest.fn().mockResolvedValue([]),
    listTools: jest.fn().mockResolvedValue([]),
  })),
}));

jest.mock('./first-party-tools-provider-service', () => ({
  FirstPartyToolsProviderService: jest.fn().mockImplementation(() => ({
    getProviderDescriptors: jest.fn().mockResolvedValue([]),
    listTools: jest.fn().mockResolvedValue([]),
    injectToolsProviderService: jest.fn(),
  })),
}));

jest.mock('./local-tools-provider-service', () => ({
  LocalToolsProviderService: jest.fn().mockImplementation(() => ({
    getProviderDescriptors: jest.fn().mockResolvedValue([]),
    listTools: jest.fn().mockResolvedValue([]),
  })),
}));

import { ToolsProviderService } from './tools-provider-service';
// Mock objects to pass to constructor
const mockFirstParty = {
  getProviderDescriptors: jest.fn().mockResolvedValue([]),
  listTools: jest.fn().mockResolvedValue([]),
  injectToolsProviderService: jest.fn(),
  executeTool: jest.fn(),
} as any;

const mockLocal = {
  getProviderDescriptors: jest.fn().mockResolvedValue([]),
  listTools: jest.fn().mockResolvedValue([]),
  getCustomTools: jest.fn().mockResolvedValue([]),
} as any;

const mockThirdParty = {
  getProviderDescriptors: jest.fn().mockResolvedValue([]),
  listTools: jest.fn().mockResolvedValue([]),
} as any;

const mockAgentManagement = {} as any;
const mockStreamingInterceptor = {
  onBeforeToolExecution: jest.fn().mockResolvedValue(undefined),
  onToolExecutionComplete: jest
    .fn()
    .mockImplementation(async (_toolId: string, result: any) => result),
} as any;

const mockSemanticService = {
  getEmbedding: jest.fn(),
  cosineSimilarity: jest.fn(),
  scoreSemanticSimilarity: jest.fn(),
  cacheEmbeddings: jest.fn().mockResolvedValue(undefined),
} as any;

beforeEach(() => jest.clearAllMocks());

it('blocks stale tool side effects without consuming or embedding native user input', async () => {
  mockFirstParty.getProviderDescriptors.mockResolvedValue([
    { id: 'p1', displayName: 'First Party', originalId: 'system', type: 'first-party' },
  ]);
  const original = 'Full user follow-up with FINAL WORDS';
  const pendingService = {
    usesNativeUserInput: jest.fn().mockReturnValue(true),
    peekNativeUserEntries: jest
      .fn()
      .mockReturnValue([{ message: original, idempotencyKey: 'user-1' }]),
    consumeAllEntries: jest.fn(),
  };
  const service = new ToolsProviderService(
    mockFirstParty,
    mockLocal,
    mockThirdParty,
    mockAgentManagement,
    mockStreamingInterceptor,
    undefined,
    pendingService as any,
    undefined,
    mockSemanticService
  );
  const result = await service.executeTool('p1_file', { action: 'delete' }, {
    sessionId: 'mike',
    source: 'mcp_stdio',
  } as any);
  expect(mockFirstParty.executeTool).not.toHaveBeenCalled();
  expect(pendingService.consumeAllEntries).not.toHaveBeenCalled();
  expect(result._meta?.x_aglit_native_user_input_pending).toBe(true);
  expect(result._meta?.x_aglit_user_msg).toBeUndefined();
  expect(JSON.stringify(result)).not.toContain(original);
});
it('skips a stale tool when user messages were pending before execution', async () => {
  const pendingService = {
    usesNativeUserInput: jest.fn().mockReturnValue(false),
    consumeAllEntries: jest.fn().mockReturnValue([{ message: 'first' }, { message: 'second' }]),
  };

  mockFirstParty.getProviderDescriptors.mockResolvedValue([
    {
      id: 'p1',
      displayName: 'First Party',
      originalId: 'system',
      type: 'first-party',
    },
  ]);
  mockFirstParty.executeTool.mockResolvedValue({
    content: [{ type: 'text', text: 'ok' }],
  });

  const pendingAwareService = new ToolsProviderService(
    mockFirstParty,
    mockLocal,
    mockThirdParty,
    mockAgentManagement,
    mockStreamingInterceptor,
    undefined,
    pendingService as any,
    undefined,
    mockSemanticService
  );

  const result = await pendingAwareService.executeTool(
    'p1_chat',
    { action: 'send_message', message: 'hi', agent_id: 'root-agent' },
    { sessionId: 'abc', source: 'mcp_stdio' } as any
  );

  expect(pendingService.consumeAllEntries).toHaveBeenCalledWith('abc');
  expect(result._meta?.x_aglit_user_msg).toBe('first\n\nsecond');
  expect(result._meta?.x_aglit_tool_skipped_for_user_message).toBe(true);
  expect(result._meta?.x_aglit_ai_hint).toContain('A user barge-in was already waiting');
  expect(result._meta?.x_aglit_ai_hint).toContain('Immediately call p1_system with action="speak"');
  expect(result._meta?.x_aglit_ai_hint).toContain('[USER MESSAGE] first\n\nsecond');
  expect(mockFirstParty.executeTool).not.toHaveBeenCalled();

  const waitResult = await pendingAwareService.executeTool(
    'p1_system',
    { action: 'wait', seconds: 1 },
    { sessionId: 'abc', source: 'mcp_stdio' } as any
  );
  expect(waitResult._meta?.result).toMatchObject({
    interruptedByUserMessage: true,
    isExecuting: false,
    statusLabel: 'New message received',
    statusDetail: 'The wait ended early so the assistant can respond.',
  });
  expect(mockFirstParty.executeTool).not.toHaveBeenCalled();
});

describe('local pause routing', () => {
  const service = () =>
    new ToolsProviderService(
      mockFirstParty,
      mockLocal,
      mockThirdParty,
      mockAgentManagement,
      mockStreamingInterceptor,
      undefined,
      undefined,
      undefined,
      mockSemanticService
    );

  beforeEach(() => {
    mockFirstParty.getProviderDescriptors.mockResolvedValue([
      { id: 'p1', displayName: 'First Party', originalId: 'system', type: 'first-party' },
    ]);
    mockFirstParty.executeTool.mockResolvedValue({
      isError: true,
      content: [{ type: 'text', text: 'Task ownership rejected by TaskTool' }],
    });
  });

  it.each([
    { action: 'update', taskId: 'owned-task', status: 'paused' },
    { action: 'pause_until', task_id: 'owned-task' },
  ])('defers a reversible pause to canonical task ownership checks: $action', async args => {
    const result = await service().executeTool('p1_task', args, {
      agentId: 'manager-agent',
      sessionId: 'manager-chat',
      source: 'mcp_stdio',
    } as any);
    expect(mockFirstParty.executeTool).toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain('Task ownership rejected by TaskTool');
  });

  it.each(['cancel', 'delete'])(
    'keeps destructive $action calls on authenticated controls',
    async action => {
      const result = await service().executeTool('p1_task', { action, taskId: 'another-task' }, {
        agentId: 'manager-agent',
        sessionId: 'manager-chat',
        source: 'mcp_stdio',
      } as any);
      expect(mockFirstParty.executeTool).not.toHaveBeenCalled();
      expect(result._meta?.code).toBe('agent_lifecycle_control_denied');
    }
  );
});
