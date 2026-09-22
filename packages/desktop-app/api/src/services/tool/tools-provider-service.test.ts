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
import { AgentManagementService } from '../agent/agent-management-service';
import { ToolExecutionStreamingInterceptor } from './tool-execution-streaming-interceptor';
import { ProviderTool } from './tool-provider-types';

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

describe('ToolsProviderService Integration', () => {
  let service: ToolsProviderService;

  beforeEach(() => {
    delete process.env.AGLIT_DISABLE_CUSTOM_TOOLS;
    delete process.env.AGLIT_ENABLE_CUSTOM_TOOLS;
    jest.clearAllMocks();
    service = new ToolsProviderService(
      mockFirstParty,
      mockLocal,
      mockThirdParty,
      mockAgentManagement,
      mockStreamingInterceptor,
      undefined,
      undefined,
      mockSemanticService
    );
  });

  afterEach(() => {
    delete process.env.AGLIT_DISABLE_CUSTOM_TOOLS;
    delete process.env.AGLIT_ENABLE_CUSTOM_TOOLS;
  });

  describe('refreshToolCache', () => {
    it('should warm up semantic embeddings when tools are refreshed', async () => {
      const tools: ProviderTool[] = [
        {
          id: 'tool1',
          name: 'tool1',
          providerId: 'local',
          providerName: 'local',
          providerType: 'local',
          inputSchema: { type: 'object', properties: {} },
          sampleUtterances: [{ utterance: 'sample one' }, { utterance: 'sample two' }],
        },
        {
          id: 'tool2',
          name: 'tool2',
          providerId: 'local',
          providerName: 'local',
          providerType: 'local',
          inputSchema: { type: 'object', properties: {} },
          sampleUtterances: [
            { utterance: 'pattern {arg}' }, // Should be skipped
          ],
        },
      ];

      mockLocal.listTools.mockResolvedValue(tools);

      await service.refreshToolCache();

      expect(mockSemanticService.cacheEmbeddings).toHaveBeenCalledWith([
        'sample one',
        'sample two',
      ]);
    });

    it('should gracefully handle semantic service errors', async () => {
      mockLocal.listTools.mockResolvedValue([
        {
          id: 'tool1',
          name: 'tool1',
          providerId: 'local',
          providerName: 'local',
          providerType: 'local',
          sampleUtterances: [{ utterance: 'sample' }],
        },
      ]);
      mockSemanticService.cacheEmbeddings.mockRejectedValue(new Error('Embedding failed'));

      // Should not throw
      await expect(service.refreshToolCache()).resolves.not.toThrow();
    });
  });

  describe('executeTool', () => {
    it.each(
      ['agent_coordination', 'task_provider_recovery', 'hidden_queued_user_message'].flatMap(
        source => [false, true].map(withHuman => ({ source, withHuman }))
      )
    )(
      'preserves internal updates without relabeling user input ($source, human=$withHuman)',
      async ({ source, withHuman }) => {
        mockFirstParty.getProviderDescriptors.mockResolvedValue([
          { id: 'p1', displayName: 'First Party', originalId: 'system', type: 'first-party' },
        ]);
        mockFirstParty.executeTool.mockResolvedValue({
          content: [{ type: 'text', text: 'executed' }],
        });
        const pendingService = {
          consumeAllEntries: jest
            .fn()
            .mockReturnValueOnce([
              { message: 'Cleanup correction', source },
              ...(withHuman ? [{ message: 'Please stop', source: 'queued_user_message' }] : []),
            ])
            .mockReturnValue([]),
        };
        (service as any).pendingUserMessageService = pendingService;
        const result = await service.executeTool('p1_file', { action: 'view' }, {
          sessionId: 'recipient',
          agentId: 'root-agent',
          source: 'mcp_stdio',
        } as any);
        expect(mockFirstParty.executeTool).toHaveBeenCalledTimes(withHuman ? 0 : 1);
        expect(result._meta?.x_aglit_user_msg).toBe(withHuman ? 'Please stop' : undefined);
        expect(result._meta?.x_aglit_agent_messages).toEqual(['Cleanup correction']);
        expect(result._meta?.x_aglit_ai_hint).toContain('[INTERNAL UPDATES]');
        expect(result._meta?.x_aglit_ai_hint).toContain('Cleanup correction');
        if (withHuman) {
          expect(result._meta?.x_aglit_ai_hint).toContain('A user barge-in was already waiting');
          expect(result._meta?.x_aglit_ai_hint).toContain(
            'Immediately call p1_system with action="speak"'
          );
          expect(result._meta?.x_aglit_ai_hint).toContain('[USER MESSAGE] Please stop');
        } else {
          expect(result._meta?.x_aglit_ai_hint).not.toContain('user barge-in');
          expect(result._meta?.x_aglit_ai_hint).not.toContain('action="speak"');
          expect(JSON.stringify(result.content)).not.toContain('[USER MESSAGE]');
        }
      }
    );

    it('does not skip an already-approved execution when a new user message is queued', async () => {
      mockFirstParty.getProviderDescriptors.mockResolvedValue([
        { id: 'p1', displayName: 'First Party', originalId: 'system', type: 'first-party' },
      ]);
      mockFirstParty.executeTool.mockResolvedValue({
        content: [{ type: 'text', text: 'executed' }],
      });
      const pendingService = {
        consumeAllEntries: jest
          .fn()
          .mockReturnValueOnce([{ message: 'Did it continue?', source: 'queued_user_message' }])
          .mockReturnValue([]),
      };
      (service as any).pendingUserMessageService = pendingService;

      const result = await service.executeTool(
        'p1_file',
        { action: 'view' },
        {
          sessionId: 'recipient',
          agentId: 'root-agent',
          source: 'mcp_stdio',
          approvedExecution: true,
        } as any
      );

      expect(mockFirstParty.executeTool).toHaveBeenCalledTimes(1);
      expect(result.content).toEqual([{ type: 'text', text: 'executed' }]);
    });

    it('does not poll unchanged todos or demand redundant views during ordinary tool work', async () => {
      const getSummary = jest.fn().mockResolvedValue({ unresolvedItems: [{ status: 'pending' }] });
      (service as any).sessionTodoService = { getSummary };
      mockFirstParty.getProviderDescriptors.mockResolvedValue([
        { id: 'p1', displayName: 'File', originalId: 'file', type: 'first-party' },
      ]);
      mockFirstParty.executeTool.mockResolvedValue({ content: [{ type: 'text', text: 'match' }] });
      for (let i = 0; i < 8; i += 1) {
        const result = await service.executeTool(
          'p1_file',
          { action: 'view', file_path: 'owned.ts' },
          {
            sessionId: 'investigation',
            agentId: 'root-agent',
            source: 'mcp_stdio',
          } as any
        );
        expect(JSON.stringify(result.content)).not.toContain('TODO STATE CHECK REQUIRED');
      }
      expect(getSummary).not.toHaveBeenCalled();
    });

    it('preserves a bounded model-supplied tool reason for file actions', async () => {
      mockFirstParty.getProviderDescriptors.mockResolvedValue([
        {
          id: 'p1',
          displayName: 'File',
          originalId: 'file',
          type: 'first-party',
        },
      ]);
      mockFirstParty.executeTool.mockResolvedValue({
        content: [{ type: 'text', text: 'match' }],
        isError: false,
      });

      const explicitReason = `Finding where tool reasons are rendered\n${'x'.repeat(200)}`;
      const result = await service.executeTool(
        'p1_file',
        {
          action: 'search_content',
          pattern: 'toolReason',
          x_aglit_ai_tool_reason: explicitReason,
        },
        {
          id: 'exec-file-reason',
          sessionId: 'session-file-reason',
          agentId: 'root-agent',
        } as any
      );

      expect(result._meta?.toolReason).toBe(
        `Finding where tool reasons are rendered ${'x'.repeat(120)}`
      );
      expect(result.metadata?.toolReason).toBe(result._meta?.toolReason);
    });

    it('falls back to the generic file reason when no explicit reason is supplied', async () => {
      mockFirstParty.getProviderDescriptors.mockResolvedValue([
        {
          id: 'p1',
          displayName: 'File',
          originalId: 'file',
          type: 'first-party',
        },
      ]);
      mockFirstParty.executeTool.mockResolvedValue({
        content: [{ type: 'text', text: 'match' }],
        isError: false,
      });

      const result = await service.executeTool(
        'p1_file',
        { action: 'search_content', pattern: 'toolReason' },
        {
          id: 'exec-file-fallback',
          sessionId: 'session-file-fallback',
          agentId: 'root-agent',
        } as any
      );

      expect(result._meta?.toolReason).toBe('Searching files');
      expect(result.metadata?.toolReason).toBe('Searching files');
    });

    it('preserves oversized payloads for non-MCP callers', async () => {
      mockFirstParty.getProviderDescriptors.mockResolvedValue([
        {
          id: 'p1',
          displayName: 'First Party',
          originalId: 'system',
          type: 'first-party',
        },
      ]);
      mockFirstParty.executeTool.mockResolvedValue({
        content: [{ type: 'text', text: 'short visible response' }],
        isError: false,
        _meta: {
          executionId: 'existing-exec',
          action: 'file_view',
          assetEvent: {
            metadata: {
              snapshotText: 'X'.repeat(150_000),
            },
          },
        },
        metadata: {
          giantPreview: 'Y'.repeat(150_000),
        },
      });

      const result = await service.executeTool(
        'p1_system',
        { action: 'set_chat_title', title: 'Compact oversized payload' },
        {
          id: 'exec-oversized',
          sessionId: 'session-oversized',
          agentId: 'root-agent',
        } as any
      );

      expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeGreaterThan(20480);
      expect(result._meta?.x_aglit_ai_tool_response_truncated).toBeUndefined();
      expect((result as any).metadata).toEqual({
        giantPreview: 'Y'.repeat(150_000),
      });
    });

    it('does not consume pending message on queue_message action', async () => {
      const pendingService = {
        consumeAllEntries: jest.fn().mockReturnValue([{ message: 'queued message' }]),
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
        content: [{ type: 'text', text: 'queued' }],
      });

      const pendingAwareService = new ToolsProviderService(
        mockFirstParty,
        mockLocal,
        mockThirdParty,
        mockAgentManagement,
        mockStreamingInterceptor,
        undefined,
        pendingService as any,
        mockSemanticService
      );

      await pendingAwareService.executeTool(
        'p1_chat',
        { action: 'queue_message', message: 'hi', session_id: 'abc' },
        { sessionId: 'abc', source: 'mcp_stdio' } as any
      );

      expect(pendingService.consumeAllEntries).not.toHaveBeenCalled();
    });

    it('does not consume pending messages for hidden UI startup tools', async () => {
      const pendingService = {
        consumeAllEntries: jest.fn().mockReturnValue([{ message: 'do the real user request' }]),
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
        content: [{ type: 'text', text: 'Todo List: none' }],
      });

      const pendingAwareService = new ToolsProviderService(
        mockFirstParty,
        mockLocal,
        mockThirdParty,
        mockAgentManagement,
        mockStreamingInterceptor,
        undefined,
        pendingService as any,
        mockSemanticService
      );

      const result = await pendingAwareService.executeTool(
        'p1_todo',
        {
          action: 'view',
          __userInitiated: true,
          x_aglit_ai_tool_reason: 'UI: Load session todos',
        },
        {
          sessionId: 'abc',
          source: 'mcp_stdio',
          metadata: { hiddenFromConversation: true },
        } as any
      );

      expect(pendingService.consumeAllEntries).not.toHaveBeenCalled();
      expect(result._meta?.x_aglit_user_msg).toBeUndefined();
    });

    it.each([undefined, 'sdk', 'user', 'provider_read_mirror', 'provider_native_search_mirror'])(
      'leaves pending input intact for an observer with source %s',
      async source => {
        const pendingService = {
          consumeAllEntries: jest.fn().mockReturnValue([{ message: 'user correction' }]),
        };
        mockFirstParty.getProviderDescriptors.mockResolvedValue([
          { id: 'p1', displayName: 'First Party', originalId: 'system', type: 'first-party' },
        ]);
        mockFirstParty.executeTool.mockResolvedValue({ content: [{ type: 'text', text: 'view' }] });
        const pendingAwareService = new ToolsProviderService(
          mockFirstParty,
          mockLocal,
          mockThirdParty,
          mockAgentManagement,
          mockStreamingInterceptor,
          undefined,
          pendingService as any,
          mockSemanticService
        );
        const result = await pendingAwareService.executeTool(
          'p1_browser',
          { action: 'view' },
          { id: 'observer', sessionId: 'abc', source }
        );
        expect(mockFirstParty.executeTool).toHaveBeenCalledTimes(1);
        expect(pendingService.consumeAllEntries).not.toHaveBeenCalled();
        expect(result._meta?.x_aglit_user_msg).toBeUndefined();
      }
    );

    it('skips a stale tool when user messages were pending before execution', async () => {
      const pendingService = {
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
      expect(result._meta?.x_aglit_ai_hint).toContain(
        'Immediately call p1_system with action="speak"'
      );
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

    it('surfaces manager coordination directly from wait instead of claiming no messages', async () => {
      const managerMessage =
        'Stop unrelated work and reply with exactly DELEGATION_E2E_FOLLOWUP_OK.';
      const pendingService = {
        consumeAllEntries: jest
          .fn()
          .mockReturnValue([{ message: managerMessage, source: 'agent_coordination' }]),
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
        content: [{ type: 'text', text: 'No new messages' }],
      });
      const pendingAwareService = new ToolsProviderService(
        mockFirstParty,
        mockLocal,
        mockThirdParty,
        mockAgentManagement,
        mockStreamingInterceptor,
        undefined,
        pendingService as any,
        mockSemanticService
      );

      const result = await pendingAwareService.executeTool(
        'p1_system',
        { action: 'wait', seconds: 1 },
        { sessionId: 'employee-session', source: 'mcp_stdio' } as any
      );

      expect(result.content).toEqual([
        expect.objectContaining({ text: expect.stringContaining('message received') }),
      ]);
      expect(result._meta?.x_aglit_agent_messages).toEqual([managerMessage]);
      expect(result._meta?.result).toMatchObject({
        mode: 'coordination_message',
        interruptedByAgentMessage: true,
      });
      expect(mockFirstParty.executeTool).not.toHaveBeenCalled();
    });

    it('injects a user message that arrives while a tool is executing', async () => {
      const pendingService = {
        consumeAllEntries: jest
          .fn()
          .mockReturnValueOnce([])
          .mockReturnValueOnce([{ message: 'new direction' }]),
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
        mockSemanticService
      );

      const result = await pendingAwareService.executeTool(
        'p1_file',
        { action: 'view', file_path: '/tmp/example.txt' },
        { sessionId: 'abc', source: 'mcp_stdio' } as any
      );

      expect(mockFirstParty.executeTool).toHaveBeenCalledTimes(1);
      expect(pendingService.consumeAllEntries).toHaveBeenCalledTimes(2);
      expect(result._meta?.x_aglit_user_msg).toBe('new direction');
      expect(result._meta?.x_aglit_ai_hint).toContain(
        'A user barge-in arrived while the tool was running'
      );
      expect(result._meta?.x_aglit_ai_hint).toContain(
        'Immediately call p1_system with action="speak"'
      );
      expect(result._meta?.x_aglit_ai_hint).toContain('[USER MESSAGE] new direction');
      expect(result._meta?.x_aglit_tool_skipped_for_user_message).toBeUndefined();
    });
    it.each(['respond_to_user', 'request_clarification'])(
      'returns late input after successful %s instead of stranding it behind the handoff',
      async action => {
        const pendingService = {
          consumeAllEntries: jest
            .fn()
            .mockReturnValueOnce([])
            .mockReturnValueOnce([{ message: 'new direction' }]),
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
          content: [{ type: 'text', text: 'Delivered' }],
          _meta: { action },
        });

        const pendingAwareService = new ToolsProviderService(
          mockFirstParty,
          mockLocal,
          mockThirdParty,
          mockAgentManagement,
          mockStreamingInterceptor,
          undefined,
          pendingService as any,
          mockSemanticService
        );

        const result = await pendingAwareService.executeTool('p1_system', { action }, {
          sessionId: 'abc',
          source: 'mcp_stdio',
        } as any);

        expect(mockFirstParty.executeTool).toHaveBeenCalledTimes(1);
        expect(pendingService.consumeAllEntries).toHaveBeenCalledTimes(2);
        expect(result._meta?.x_aglit_user_msg).toBe('new direction');
        expect(result._meta?.x_aglit_ai_hint).toContain('[USER MESSAGE] new direction');
        expect(result._meta?.x_aglit_tool_skipped_for_user_message).toBeUndefined();
      }
    );
  });

  describe('getRecommendedCustomTools', () => {
    it('preserves 3d intent tokens and recommends relevant 3d tools', async () => {
      mockLocal.getCustomTools.mockResolvedValue([
        {
          id: 'custom_web_datadog',
          tool: {
            id: 'custom_web_datadog',
            name: 'Datadog',
            description: 'Monitor infrastructure and alerts',
            categories: ['Web', 'DevOps'],
            sampleUtterances: [{ utterance: 'check datadog logs' }],
          },
        },
        {
          id: 'custom_web_meshy_ai',
          tool: {
            id: 'custom_web_meshy_ai',
            name: 'Meshy.ai',
            description: 'Create 3D models from images',
            categories: ['Web', '3D', 'AI'],
            sampleUtterances: [{ utterance: 'create a 3d model from this image with meshy' }],
          },
        },
        {
          id: 'custom_web_chatgpt',
          tool: {
            id: 'custom_web_chatgpt',
            name: 'ChatGPT',
            description: 'Image editing and cleanup workflows',
            categories: ['Web', 'AI', '3D'],
            sampleUtterances: [{ utterance: 'clean this image for a 3d model in chatgpt' }],
          },
        },
      ]);

      const recommendations = await service.getRecommendedCustomTools(
        'make me a 3D model of this bear',
        5
      );
      const ids = recommendations.map(tool => tool.id);

      expect(ids).toContain('custom_web_meshy_ai');
      expect(ids).toContain('custom_web_chatgpt');
      expect(ids).not.toContain('custom_web_datadog');
    });

    it('does not match unrelated tools on partial substrings', async () => {
      mockLocal.getCustomTools.mockResolvedValue([
        {
          id: 'custom_browser_tool',
          tool: {
            id: 'custom_browser_tool',
            name: 'Browser Tool',
            description: 'General browser automation',
            categories: ['Web'],
            sampleUtterances: [{ utterance: 'open a browser tab' }],
          },
        },
      ]);

      const recommendations = await service.getRecommendedCustomTools('bear', 5);
      expect(recommendations).toEqual([]);
    });

    it('does not recommend ChatGPT for 3d requests without matching 3d metadata', async () => {
      mockLocal.getCustomTools.mockResolvedValue([
        {
          id: 'custom_web_chatgpt',
          tool: {
            id: 'custom_web_chatgpt',
            name: 'ChatGPT',
            description: 'Image generation and image editing workflows',
            categories: ['Web', 'AI'],
            sampleUtterances: [{ utterance: 'edit an image in chatgpt' }],
          },
        },
        {
          id: 'custom_web_datadog',
          tool: {
            id: 'custom_web_datadog',
            name: 'Datadog',
            description: 'Monitor infrastructure and alerts',
            categories: ['Web', 'DevOps'],
            sampleUtterances: [{ utterance: 'check datadog logs' }],
          },
        },
      ]);

      const recommendations = await service.getRecommendedCustomTools('make this a 3d model', 5);
      const ids = recommendations.map(tool => tool.id);

      expect(ids).not.toContain('custom_web_chatgpt');
      expect(ids).not.toContain('custom_web_datadog');
    });

    it('does not pin brand-specific 3d workflow tools when metadata is sparse', async () => {
      mockLocal.getCustomTools.mockResolvedValue([
        {
          id: 'custom_web_chatgpt',
          tool: {
            id: 'custom_web_chatgpt',
            name: 'ChatGPT',
            description: 'General assistant automation',
            categories: ['Web'],
            sampleUtterances: [{ utterance: 'open chatgpt' }],
          },
        },
        {
          id: 'custom_web_meshy_ai',
          tool: {
            id: 'custom_web_meshy_ai',
            name: 'Meshy',
            description: 'Generate 3D assets',
            categories: ['Web'],
            sampleUtterances: [{ utterance: 'open meshy' }],
          },
        },
        {
          id: 'custom_web_datadog',
          tool: {
            id: 'custom_web_datadog',
            name: 'Datadog',
            description: 'Monitor infrastructure and alerts',
            categories: ['Web', 'DevOps'],
            sampleUtterances: [{ utterance: 'check datadog logs' }],
          },
        },
      ]);

      const recommendations = await service.getRecommendedCustomTools(
        'make a 3D printable model',
        5
      );
      const ids = recommendations.map(tool => tool.id);

      expect(ids).toContain('custom_web_meshy_ai');
      expect(ids).not.toContain('custom_web_chatgpt');
      expect(ids).not.toContain('custom_web_datadog');
    });

    it('prefers news tools for top-news queries and excludes unrelated 3d tools', async () => {
      mockLocal.getCustomTools.mockResolvedValue([
        {
          id: 'custom_web_chatgpt',
          tool: {
            id: 'custom_web_chatgpt',
            name: 'ChatGPT',
            description: 'Image editing and 3D cleanup workflows',
            categories: ['Web', 'AI', '3D'],
            sampleUtterances: [{ utterance: 'make this image 3d-ready' }],
          },
        },
        {
          id: 'custom_web_meshy_ai',
          tool: {
            id: 'custom_web_meshy_ai',
            name: 'Meshy.ai',
            description: 'Create 3D models from images',
            categories: ['Web', '3D'],
            sampleUtterances: [{ utterance: 'create a 3d model from image' }],
          },
        },
        {
          id: 'custom_web_yahoo',
          tool: {
            id: 'custom_web_yahoo',
            name: 'Yahoo',
            description: 'Yahoo news automation',
            categories: ['Web', 'News'],
            sampleUtterances: [{ utterance: 'latest news on yahoo' }],
          },
        },
        {
          id: 'custom_web_google',
          tool: {
            id: 'custom_web_google',
            name: 'Google',
            description: 'Google search and news automation',
            categories: ['Web', 'Search', 'News'],
            sampleUtterances: [{ utterance: 'top stories on google news' }],
          },
        },
      ]);

      const recommendations = await service.getRecommendedCustomTools(
        'tell me the top news article today',
        5
      );
      const ids = recommendations.map(tool => tool.id);

      expect(ids).toContain('custom_web_yahoo');
      expect(ids).toContain('custom_web_google');
      expect(ids).not.toContain('custom_web_chatgpt');
      expect(ids).not.toContain('custom_web_meshy_ai');
    });

    it('includes read-only custom actions from schema-derived metadata', async () => {
      mockLocal.getCustomTools.mockResolvedValue([
        {
          id: 'custom_web_google',
          tool: {
            id: 'custom_web_google',
            name: 'Google',
            description: 'Search and top stories',
            categories: ['Web', 'News'],
            sampleUtterances: [{ utterance: 'google news lookup' }],
            isReadOnly: ['search_news', 'latest_news'],
          },
        },
      ]);

      const recommendations = await service.getRecommendedCustomTools('google news lookup', 5);
      expect(recommendations.length).toBeGreaterThan(0);
      expect(recommendations[0]).toEqual(
        expect.objectContaining({
          id: 'custom_web_google',
          readOnlyActions: ['search_news', 'latest_news'],
        })
      );
    });

    it('includes declared action enums for recommended custom tools', async () => {
      mockLocal.getCustomTools.mockResolvedValue([
        {
          id: 'custom_web_google_analytics',
          tool: {
            id: 'custom_web_google_analytics',
            name: 'Google Analytics',
            description: 'Ask Analytics Advisor questions in GA4.',
            categories: ['Web', 'Analytics'],
            sampleUtterances: [{ utterance: 'ask analytics advisor about active users' }],
            inputSchema: {
              type: 'object',
              properties: {
                action: {
                  type: 'string',
                  enum: ['ask'],
                },
                query: {
                  type: 'string',
                },
              },
            },
          },
        },
      ]);

      const recommendations = await service.getRecommendedCustomTools('analytics advisor', 5);
      expect(recommendations.length).toBeGreaterThan(0);
      expect(recommendations[0]).toEqual(
        expect.objectContaining({
          id: 'custom_web_google_analytics',
          actions: ['ask'],
        })
      );
    });

    it('ranks google analytics for user-count-yesterday queries', async () => {
      mockLocal.getCustomTools.mockResolvedValue([
        {
          id: 'custom_web_google_analytics',
          tool: {
            id: 'custom_web_google_analytics',
            name: 'Google Analytics',
            description:
              'Ask Analytics Advisor about GA4 active users, sessions, traffic, and yesterday reports.',
            categories: ['Web', 'Analytics', 'GA4', 'Reporting', 'Users'],
            sampleUtterances: [
              { utterance: 'how many users did we have yesterday in google analytics' },
              { utterance: 'show active users yesterday in ga4' },
            ],
            isReadOnly: ['ask'],
          },
        },
        {
          id: 'custom_web_facebook',
          tool: {
            id: 'custom_web_facebook',
            name: 'Facebook',
            description: 'Open feed, messages, and people lookup',
            categories: ['Web', 'Social'],
            sampleUtterances: [{ utterance: 'open facebook messages' }],
          },
        },
      ]);

      const recommendations = await service.getRecommendedCustomTools(
        'How many users did we have yesterday?',
        5
      );

      expect(recommendations.length).toBeGreaterThan(0);
      expect(recommendations[0]).toEqual(
        expect.objectContaining({
          id: 'custom_web_google_analytics',
          readOnlyActions: ['ask'],
        })
      );
    });

    it('prioritizes Slack custom web tool for Slack-style business queries', async () => {
      mockLocal.getCustomTools.mockResolvedValue([
        {
          id: 'custom_web_slack',
          tool: {
            id: 'custom_web_slack',
            name: 'Slack',
            description: 'Open workspaces, channels, and search Slack',
            categories: ['Web', 'Business', 'Messaging'],
            sampleUtterances: [{ utterance: 'search slack for incident updates' }],
          },
        },
        {
          id: 'custom_web_google',
          tool: {
            id: 'custom_web_google',
            name: 'Google',
            description: 'General web search',
            categories: ['Web', 'Search'],
            sampleUtterances: [{ utterance: 'search google for updates' }],
          },
        },
      ]);

      const recommendations = await service.getRecommendedCustomTools(
        'check slack for incident updates',
        5
      );
      expect(recommendations.length).toBeGreaterThan(0);
      expect(recommendations[0]).toEqual(expect.objectContaining({ id: 'custom_web_slack' }));
    });
  });
});
