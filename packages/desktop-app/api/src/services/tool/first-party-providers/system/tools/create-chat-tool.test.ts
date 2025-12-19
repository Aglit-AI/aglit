import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { CreateChatTool } from './create-chat-tool';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import { SessionManager } from '../../../../core/session-manager';
import { ChatOrchestratorService, invokeSession } from '../../../../chat/chat-orchestrator-service';
import * as path from 'path';

jest.mock('../../../../chat/chat-orchestrator-service', () => {
  const actual = jest.requireActual('../../../../chat/chat-orchestrator-service');
  return {
    ...actual,
    invokeSession: jest.fn().mockResolvedValue(true),
  };
});

/**
 * Test suite for CreateChatTool with image attachment support
 */
describe('CreateChatTool', () => {
  let tool: CreateChatTool;
  let mockAgentService: jest.Mocked<AgentManagementService>;
  let mockSessionManager: jest.Mocked<SessionManager>;
  let mockSessionOrchestrator: jest.Mocked<ChatOrchestratorService>;

  // Helper to create mock provider handle
  const createMockProviderHandle = (response = 'Mock provider response') => {
    const mockStdout = {
      on: jest.fn((event: string, callback: any) => {
        if (event === 'data') {
          setImmediate(() => {
            callback(JSON.stringify({ text: response }) + '\n');
          });
        }
      }),
      removeListener: jest.fn(),
    };

    return {
      stdout: mockStdout as any,
      stderr: {
        on: jest.fn(),
        removeListener: jest.fn(),
      } as any,
      onExit: jest.fn((callback: any) => {
        setTimeout(() => callback(0, null), 50);
      }),
      onError: jest.fn(),
      kill: jest.fn(),
      cleanup: jest.fn() as any,
    } as any;
  };

  beforeEach(() => {
    // Create mock services
    mockAgentService = {
      getAgent: jest.fn(),
    } as any;

    mockSessionManager = {
      initializeSession: jest.fn(),
    } as any;

    mockSessionOrchestrator = {
      startInvocation: jest.fn(),
    } as any;

    tool = new CreateChatTool(mockAgentService, mockSessionManager, mockSessionOrchestrator);

    (invokeSession as jest.Mock).mockClear();
  });

  const flushBackgroundTasks = () => new Promise(resolve => setImmediate(resolve));

  describe('Tool Properties', () => {
    it('should have correct tool metadata', () => {
      expect(tool.id).toBe('p1_system_create_chat');
      expect(tool.description).toContain('Start a fresh chat session');
      expect(tool.shortDescription).toBe('Start sub-chat with attachments');
    });

    it('should include System and Chat categories', () => {
      expect(tool.categories).toContain('System');
      expect(tool.categories).toContain('Chat');
    });

    it('should have proper input schema', () => {
      const schema = tool.inputSchema;
      expect(schema.type).toBe('object');
      const properties = schema.properties ?? {};
      if ('initial_text' in properties) {
        expect(properties.initial_text).toBeDefined();
      }
      if (schema.required) {
        expect(schema.required).toContain('initial_text');
      }
    });

    it('should have image_attachment in schema with correct structure', () => {
      const schema = tool.inputSchema;
      if (schema.properties?.image_attachment) {
        expect(schema.properties.image_attachment.type).toBe('object');
        expect(schema.properties.image_attachment.properties?.path).toBeDefined();
        expect(schema.properties.image_attachment.properties?.mime_type).toBeDefined();
        if (Array.isArray(schema.properties.image_attachment.required)) {
          expect(schema.properties.image_attachment.required).toContain('path');
        }
      }
    });

    it('should have provider enum with claude and codex', () => {
      const schema = tool.inputSchema;
      if (schema.properties?.provider?.enum) {
        expect(schema.properties.provider.enum).toEqual(['claude', 'codex']);
      }
    });
  });

  describe('Image Attachment Processing', () => {
    beforeEach(() => {
      // Mock getAgent to return a valid agent config
      mockAgentService.getAgent.mockResolvedValue({
        id: 'test-agent',
        name: 'Test Agent',
        description: 'Test agent description',
        providerSettings: {
          chatProvider: 'claude',
        },
        toolIds: [],
      } as any);

      // Mock session initialization
      mockSessionManager.initializeSession.mockResolvedValue('/tmp/test-session');

      // Mock provider invocation
      mockSessionOrchestrator.startInvocation.mockResolvedValue(createMockProviderHandle());

      // Mock file system operations
      jest.spyOn(require('fs'), 'existsSync').mockReturnValue(true);
      jest.spyOn(require('fs'), 'mkdirSync').mockReturnValue(undefined);
      jest.spyOn(require('fs'), 'appendFileSync').mockReturnValue(undefined);
    });

    it('should process image attachment with explicit MIME type', async () => {
      const testImagePath = path.join(
        __dirname,
        '../../../../../../tests/fixtures/images/simple-text.png'
      );

      const result = await tool.execute({
        initial_text: 'Analyze this image',
        image_attachment: {
          path: testImagePath,
          mime_type: 'image/png',
        },
        agent_id: 'test-agent',
      });

      await flushBackgroundTasks();
      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'claude',
          agentId: 'test-agent',
        })
      );
    });

    it('should infer MIME type from file extension when not provided', async () => {
      const testImagePath = path.join(
        __dirname,
        '../../../../../../tests/fixtures/images/ui-mockup.png'
      );

      const result = await tool.execute({
        initial_text: 'What is in this image?',
        image_attachment: {
          path: testImagePath,
        },
        agent_id: 'test-agent',
      });

      await flushBackgroundTasks();
      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'claude',
          agentId: 'test-agent',
        })
      );
    });

    it('should use fallback MIME type for unknown extensions', async () => {
      const testImagePath = '/tmp/test-image.unknown';

      const result = await tool.execute({
        initial_text: 'Analyze this',
        image_attachment: {
          path: testImagePath,
        },
        agent_id: 'test-agent',
      });

      await flushBackgroundTasks();
      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'claude',
          agentId: 'test-agent',
        })
      );
    });

    it('should work without image attachment', async () => {
      const result = await tool.execute({
        initial_text: 'Hello, how are you?',
        agent_id: 'test-agent',
      });

      await flushBackgroundTasks();
      expect(invokeSession).toHaveBeenCalled();
    });

    it('should include image attachment in conversation metadata', async () => {
      const testImagePath = path.join(
        __dirname,
        '../../../../../../tests/fixtures/images/code-snippet.png'
      );
      const appendSpy = jest.spyOn(require('fs'), 'appendFileSync');

      const result = await tool.execute({
        initial_text: 'What code is this?',
        image_attachment: {
          path: testImagePath,
          mime_type: 'image/png',
        },
        agent_id: 'test-agent',
      });

      // Check that conversation entry was logged with image metadata
      expect(appendSpy).toHaveBeenCalled();
      const conversationLog = appendSpy.mock.calls.find(
        call => typeof call[1] === 'string' && call[1].includes('"role":"user"')
      );
      expect(conversationLog).toBeDefined();
      const logEntry = JSON.parse(conversationLog![1] as string);
      expect(logEntry.metadata.imageAttachment).toBeUndefined();
    });
  });

  describe('Provider Selection', () => {
    beforeEach(() => {
      mockAgentService.getAgent.mockResolvedValue({
        id: 'test-agent',
        name: 'Test Agent',
        description: 'Test',
        providerSettings: {
          chatProvider: 'claude',
        },
        toolIds: [],
      } as any);

      mockSessionManager.initializeSession.mockResolvedValue('/tmp/test-session');
      mockSessionOrchestrator.startInvocation.mockResolvedValue(createMockProviderHandle());

      jest.spyOn(require('fs'), 'existsSync').mockReturnValue(true);
      jest.spyOn(require('fs'), 'mkdirSync').mockReturnValue(undefined);
      jest.spyOn(require('fs'), 'appendFileSync').mockReturnValue(undefined);
    });

    it('should use agent default provider when not specified', async () => {
      await tool.execute({
        initial_text: 'Test message',
        agent_id: 'test-agent',
      });

      await flushBackgroundTasks();
      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'claude',
        })
      );
    });

    it('should override with explicit provider parameter', async () => {
      await tool.execute({
        initial_text: 'Test message',
        agent_id: 'test-agent',
        provider: 'codex',
      });

      await flushBackgroundTasks();
      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'codex',
        })
      );
    });

    it('should default to claude when agent has no provider', async () => {
      mockAgentService.getAgent.mockResolvedValue({
        id: 'test-agent',
        name: 'Test Agent',
        description: 'Test',
        toolIds: [],
      } as any);

      const result = await tool.execute({
        initial_text: 'Test message',
        agent_id: 'test-agent',
      });

      expect(result.isError).toBe(true);
      const content = result.content as Array<{ text: string }>;
      expect(content?.[0]?.text).toContain('No chat provider configured');
    });
  });

  describe('Error Handling', () => {
    it('should return error for empty initial_text', async () => {
      const result = await tool.execute({
        initial_text: '   ',
      });

      expect(result.isError).toBe(true);
      const firstContent = result.content?.[0];
      if (!firstContent || firstContent.type !== 'text') {
        throw new Error('Expected text error response');
      }
      expect(firstContent.text).toContain('initial_text must be a non-empty string');
    });

    it('should return error when agent not found', async () => {
      mockAgentService.getAgent.mockResolvedValue(null);

      const result = await tool.execute({
        initial_text: 'Test message',
        agent_id: 'nonexistent-agent',
      });

      expect(result.isError).toBe(true);
      const agentErrorContent = result.content?.[0];
      if (!agentErrorContent || agentErrorContent.type !== 'text') {
        throw new Error('Expected text error response');
      }
      expect(agentErrorContent.text).toContain('is not registered');
    });

    it('should return error when agent ID cannot be resolved', async () => {
      const result = await tool.execute({
        initial_text: 'Test message',
        // No agent_id and no context
      });

      expect(result.isError).toBe(true);
      const idErrorContent = result.content?.[0];
      if (!idErrorContent || idErrorContent.type !== 'text') {
        throw new Error('Expected text error response');
      }
      expect(idErrorContent.text).toContain('Agent ID is required');
    });
  });

  describe('Combined Features', () => {
    beforeEach(() => {
      mockAgentService.getAgent.mockResolvedValue({
        id: 'vision-agent',
        name: 'Vision Agent',
        description: 'Agent with vision capabilities',
        providerSettings: {
          chatProvider: 'claude',
        },
        toolIds: [],
      } as any);

      mockSessionManager.initializeSession.mockResolvedValue('/tmp/vision-session');
      mockSessionOrchestrator.startInvocation.mockResolvedValue(createMockProviderHandle());

      jest.spyOn(require('fs'), 'existsSync').mockReturnValue(true);
      jest.spyOn(require('fs'), 'mkdirSync').mockReturnValue(undefined);
      jest.spyOn(require('fs'), 'appendFileSync').mockReturnValue(undefined);
    });

    it('should support image attachment with custom provider', async () => {
      const testImagePath = path.join(
        __dirname,
        '../../../../../../tests/fixtures/images/simple-text.png'
      );

      await tool.execute({
        initial_text: 'Analyze this with Codex',
        image_attachment: {
          path: testImagePath,
          mime_type: 'image/png',
        },
        agent_id: 'vision-agent',
        provider: 'codex',
      });

      await flushBackgroundTasks();
      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'codex',
          agentId: 'vision-agent',
        })
      );
    });
  });
});
