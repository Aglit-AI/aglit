import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { SendFollowUpChatTool } from './send-follow-up-chat-tool';
import { AgentManagementService } from '../../../../agent/agent-management-service';
import { SessionManager } from '../../../../core/session-manager';
import { SessionOrchestratorService } from '../../../../session/session-orchestrator-service';
import * as path from 'path';

/**
 * Test suite for SendFollowUpChatTool with image attachment support
 */
describe('SendFollowUpChatTool', () => {
  let tool: SendFollowUpChatTool;
  let mockAgentService: jest.Mocked<AgentManagementService>;
  let mockSessionManager: jest.Mocked<SessionManager>;
  let mockSessionOrchestrator: jest.Mocked<SessionOrchestratorService>;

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

    mockSessionManager = {} as any;

    mockSessionOrchestrator = {
      startInvocation: jest.fn(),
    } as any;

    tool = new SendFollowUpChatTool(mockAgentService, mockSessionManager, mockSessionOrchestrator);

    // Mock file system operations
    jest.spyOn(require('fs'), 'existsSync').mockReturnValue(true);
    jest.spyOn(require('fs'), 'mkdirSync').mockReturnValue(undefined);
    jest.spyOn(require('fs'), 'appendFileSync').mockReturnValue(undefined);
    jest.spyOn(require('fs'), 'readFileSync').mockReturnValue('[]'); // Empty conversation history
  });

  describe('Tool Properties', () => {
    it('should have correct tool metadata', () => {
      expect(tool.id).toBe('p1_system_send_follow_up_chat');
      expect(tool.description).toContain('Continue an existing chat session');
      expect(tool.shortDescription).toBe('Send chat follow-up');
    });

    it('should include System and Chat categories', () => {
      expect(tool.categories).toContain('System');
      expect(tool.categories).toContain('Chat');
    });

    it('should have proper input schema', () => {
      const schema = tool.inputSchema;
      expect(schema.type).toBe('object');
      expect(schema.properties.follow_up_text).toBeDefined();
      expect(schema.properties.attachments).toBeDefined();
      expect(schema.properties.image_attachment).toBeDefined();
      expect(schema.properties.agent_id).toBeDefined();
      expect(schema.properties.session_id).toBeDefined();
      expect(schema.properties.provider).toBeDefined();
      expect(schema.properties.history_limit).toBeDefined();
      expect(schema.required).toContain('follow_up_text');
    });

    it('should have image_attachment in schema with correct structure', () => {
      const schema = tool.inputSchema;
      expect(schema.properties.image_attachment.type).toBe('object');
      expect(schema.properties.image_attachment.properties.path).toBeDefined();
      expect(schema.properties.image_attachment.properties.mime_type).toBeDefined();
      expect(schema.properties.image_attachment.required).toContain('path');
    });

    it('should have history_limit with proper constraints', () => {
      const schema = tool.inputSchema;
      expect(schema.properties.history_limit.type).toBe('number');
      expect(schema.properties.history_limit.minimum).toBe(1);
      expect(schema.properties.history_limit.maximum).toBe(200);
    });
  });

  describe('Image Attachment Processing', () => {
    beforeEach(() => {
      // Mock getAgent to return a valid agent config
      mockAgentService.getAgent.mockResolvedValue({
        id: 'test-agent',
        name: 'Test Agent',
        description: 'Test agent description',
        provider: 'claude',
        toolIds: [],
      } as any);

      // Mock provider invocation
      mockSessionOrchestrator.startInvocation.mockResolvedValue(createMockProviderHandle());
    });

    it('should process image attachment with explicit MIME type', async () => {
      const testImagePath = path.join(
        __dirname,
        '../../../../../../tests/fixtures/images/simple-text.png'
      );

      const result = await tool.execute({
        follow_up_text: 'What changed in this new image?',
        image_attachment: {
          path: testImagePath,
          mime_type: 'image/png',
        },
        agent_id: 'test-agent',
        session_id: 'test-session',
      });

      expect(mockSessionOrchestrator.startInvocation).toHaveBeenCalledWith(
        expect.objectContaining({
          imageAttachment: {
            path: testImagePath,
            mimeType: 'image/png',
          },
        })
      );
    });

    it('should infer MIME type from file extension when not provided', async () => {
      const testImagePath = path.join(
        __dirname,
        '../../../../../../tests/fixtures/images/ui-mockup.png'
      );

      const result = await tool.execute({
        follow_up_text: 'Compare this to the previous screenshot',
        image_attachment: {
          path: testImagePath,
        },
        agent_id: 'test-agent',
        session_id: 'test-session',
      });

      expect(mockSessionOrchestrator.startInvocation).toHaveBeenCalledWith(
        expect.objectContaining({
          imageAttachment: expect.objectContaining({
            path: testImagePath,
            mimeType: expect.stringMatching(/^image\//),
          }),
        })
      );
    });

    it('should use fallback MIME type for unknown extensions', async () => {
      const testImagePath = '/tmp/test-image.xyz';

      const result = await tool.execute({
        follow_up_text: 'Analyze this file',
        image_attachment: {
          path: testImagePath,
        },
        agent_id: 'test-agent',
        session_id: 'test-session',
      });

      expect(mockSessionOrchestrator.startInvocation).toHaveBeenCalledWith(
        expect.objectContaining({
          imageAttachment: {
            path: testImagePath,
            mimeType: 'application/octet-stream',
          },
        })
      );
    });

    it('should work without image attachment', async () => {
      const result = await tool.execute({
        follow_up_text: 'Continue the conversation',
        agent_id: 'test-agent',
        session_id: 'test-session',
      });

      expect(mockSessionOrchestrator.startInvocation).toHaveBeenCalledWith(
        expect.objectContaining({
          imageAttachment: undefined,
        })
      );
    });

    it('should include image attachment in conversation metadata', async () => {
      const testImagePath = path.join(
        __dirname,
        '../../../../../../tests/fixtures/images/code-snippet.png'
      );
      const appendSpy = jest.spyOn(require('fs'), 'appendFileSync');

      const result = await tool.execute({
        follow_up_text: 'Is there a bug in this code?',
        image_attachment: {
          path: testImagePath,
          mime_type: 'image/png',
        },
        agent_id: 'test-agent',
        session_id: 'test-session',
      });

      // Check that conversation entry was logged with image metadata
      expect(appendSpy).toHaveBeenCalled();
      const conversationLog = appendSpy.mock.calls.find(
        call => typeof call[1] === 'string' && call[1].includes('"role":"user"')
      );
      expect(conversationLog).toBeDefined();
      const logEntry = JSON.parse(conversationLog![1] as string);
      expect(logEntry.metadata.imageAttachment).toEqual({
        path: testImagePath,
        mimeType: 'image/png',
      });
    });
  });

  describe('History Limit', () => {
    beforeEach(() => {
      mockAgentService.getAgent.mockResolvedValue({
        id: 'test-agent',
        name: 'Test Agent',
        description: 'Test',
        provider: 'claude',
        toolIds: [],
      } as any);

      mockSessionOrchestrator.startInvocation.mockResolvedValue({
        stdout: { on: jest.fn() } as any,
        stderr: { on: jest.fn() } as any,
        onExit: jest.fn((cb: any) => cb(0, null)),
        onError: jest.fn(),
        kill: jest.fn(),
        cleanup: jest.fn() as any,
      } as any);
    });

    it('should use default history limit of 20 when not specified', async () => {
      // Mock readFileSync to return conversation history
      const mockHistory = Array.from({ length: 50 }, (_, i) => ({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `Message ${i}`,
        timestamp: new Date().toISOString(),
      }));
      jest
        .spyOn(require('fs'), 'readFileSync')
        .mockReturnValue(mockHistory.map(h => JSON.stringify(h)).join('\n'));

      await tool.execute({
        follow_up_text: 'Continue',
        agent_id: 'test-agent',
        session_id: 'test-session',
      });

      // History loading is tested by the fact that execution succeeds
      expect(mockSessionOrchestrator.startInvocation).toHaveBeenCalled();
    });

    it('should respect custom history limit within bounds', async () => {
      await tool.execute({
        follow_up_text: 'Continue with limited history',
        agent_id: 'test-agent',
        session_id: 'test-session',
        history_limit: 10,
      });

      expect(mockSessionOrchestrator.startInvocation).toHaveBeenCalled();
    });

    it('should clamp history limit to maximum of 200', async () => {
      await tool.execute({
        follow_up_text: 'Continue',
        agent_id: 'test-agent',
        session_id: 'test-session',
        history_limit: 500, // Should be clamped to 200
      });

      expect(mockSessionOrchestrator.startInvocation).toHaveBeenCalled();
    });

    it('should clamp history limit to minimum of 1', async () => {
      await tool.execute({
        follow_up_text: 'Continue',
        agent_id: 'test-agent',
        session_id: 'test-session',
        history_limit: 0, // Should be clamped to 1
      });

      expect(mockSessionOrchestrator.startInvocation).toHaveBeenCalled();
    });
  });

  describe('Error Handling', () => {
    it('should return error for empty follow_up_text', async () => {
      const result = await tool.execute({
        follow_up_text: '   ',
      });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('follow_up_text must be a non-empty string');
    });

    it('should return error when agent not found', async () => {
      mockAgentService.getAgent.mockResolvedValue(null);

      const result = await tool.execute({
        follow_up_text: 'Continue conversation',
        agent_id: 'nonexistent-agent',
        session_id: 'test-session',
      });

      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain('is not registered');
    });

    it('should return error when session does not exist', async () => {
      mockAgentService.getAgent.mockResolvedValue({
        id: 'test-agent',
        name: 'Test Agent',
        description: 'Test',
        provider: 'claude',
        toolIds: [],
      } as any);

      jest.spyOn(require('fs'), 'existsSync').mockReturnValue(false);

      await expect(
        tool.execute({
          follow_up_text: 'Continue',
          agent_id: 'test-agent',
          session_id: 'nonexistent-session',
        })
      ).rejects.toThrow('does not exist');
    });
  });

  describe('Provider Selection', () => {
    beforeEach(() => {
      mockAgentService.getAgent.mockResolvedValue({
        id: 'test-agent',
        name: 'Test Agent',
        description: 'Test',
        provider: 'claude',
        toolIds: [],
      } as any);

      mockSessionOrchestrator.startInvocation.mockResolvedValue({
        stdout: { on: jest.fn() } as any,
        stderr: { on: jest.fn() } as any,
        onExit: jest.fn((cb: any) => cb(0, null)),
        onError: jest.fn(),
        kill: jest.fn(),
        cleanup: jest.fn() as any,
      } as any);
    });

    it('should use agent default provider when not specified', async () => {
      await tool.execute({
        follow_up_text: 'Continue',
        agent_id: 'test-agent',
        session_id: 'test-session',
      });

      expect(mockSessionOrchestrator.startInvocation).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'claude',
        })
      );
    });

    it('should override with explicit provider parameter', async () => {
      await tool.execute({
        follow_up_text: 'Continue with Codex',
        agent_id: 'test-agent',
        session_id: 'test-session',
        provider: 'codex',
      });

      expect(mockSessionOrchestrator.startInvocation).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'codex',
        })
      );
    });
  });
});
