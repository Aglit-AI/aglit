/// <reference types="jest" />
import 'reflect-metadata';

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

const mockToolMatchingService = {
  resolveCustomToolSampleUtterance: jest.fn().mockResolvedValue({ normalized: null, matches: [] }),
} as any;

describe('ToolsProviderService Integration', () => {
  let service: ToolsProviderService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ToolsProviderService(
      mockFirstParty,
      mockLocal,
      mockThirdParty,
      mockAgentManagement,
      mockStreamingInterceptor,
      undefined,
      undefined,
      mockSemanticService,
      mockToolMatchingService
    );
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
          sampleUtterances: [{ utterance: 'sample one' }, { utterance: 'sample two' }],
        },
        {
          id: 'tool2',
          name: 'tool2',
          providerId: 'local',
          providerName: 'local',
          providerType: 'local',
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

  describe('resolveCustomToolSampleUtterance', () => {
    it('should delegate to ToolMatchingService', async () => {
      mockLocal.listTools.mockResolvedValue([
        {
          id: 'tool1',
          name: 'tool1',
          providerId: 'local',
          providerName: 'local',
          providerType: 'local',
        },
      ]);

      const expectedResult = {
        normalized: 'test',
        matches: [],
        matchType: 'fuzzy' as const, // explicit cast
      };
      mockToolMatchingService.resolveCustomToolSampleUtterance.mockResolvedValue(expectedResult);

      const result = await service.resolveCustomToolSampleUtterance({
        utterance: 'test',
      });

      expect(mockToolMatchingService.resolveCustomToolSampleUtterance).toHaveBeenCalledWith(
        expect.objectContaining({
          utterance: 'test',
          allTools: expect.arrayContaining([expect.objectContaining({ name: 'tool1' })]),
        })
      );
      expect(result).toBe(expectedResult);
    });
  });

  describe('executeTool', () => {
    it('does not consume pending message on queue_message action', async () => {
      const pendingService = {
        consumeAll: jest.fn().mockReturnValue(['queued message']),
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
        mockSemanticService,
        mockToolMatchingService
      );

      await pendingAwareService.executeTool(
        'p1_chat',
        { action: 'queue_message', message: 'hi', session_id: 'abc' },
        { sessionId: 'abc' } as any
      );

      expect(pendingService.consumeAll).not.toHaveBeenCalled();
    });

    it('injects all pending messages into x_aglit_user_msg', async () => {
      const pendingService = {
        consumeAll: jest.fn().mockReturnValue(['first', 'second']),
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
        mockSemanticService,
        mockToolMatchingService
      );

      const result = await pendingAwareService.executeTool(
        'p1_chat',
        { action: 'send_message', message: 'hi', agent_id: 'root-agent' },
        { sessionId: 'abc' } as any
      );

      expect(pendingService.consumeAll).toHaveBeenCalledWith('abc');
      expect(result._meta?.x_aglit_user_msg).toBe('first\n\nsecond');
    });
  });
});
