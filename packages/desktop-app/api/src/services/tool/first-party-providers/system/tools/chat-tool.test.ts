/// <reference types="jest" />
/**
 * ChatTool Unit Tests
 *
 * Tests the chat tool functionality including:
 * - Hidden mode for ephemeral LLM calls (no session files created)
 * - Send message routing (new session vs follow-up vs hidden)
 * - Error handling
 *
 * To run:
 *   pnpm exec jest --config packages/desktop-app/jest.config.js \
 *     packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/chat-tool.test.ts --runInBand
 */

// Mock electron before any imports that might need it
jest.mock('electron', () => ({
  app: {
    getPath: jest.fn(() => '/tmp/test-app-data'),
    getVersion: jest.fn(() => '1.0.0'),
    getName: jest.fn(() => 'test-app'),
    isPackaged: false,
  },
  BrowserWindow: jest.fn(),
  ipcMain: {
    on: jest.fn(),
    handle: jest.fn(),
  },
}));

// Mock base-router (in utils/) to break Electron import chain
jest.mock('../../../../../utils/base-router', () => ({
  BaseRouter: class MockBaseRouter {
    router = { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() };
    registerRoutes() {}
  },
}));

// Mock PendingUserMessageService
const mockPendingUserMessageService = {
  queue: jest.fn(),
  consume: jest.fn(),
  peek: jest.fn(),
};

// Mock tsyringe container
jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn((token: any) => {
      if (token?.name === 'PendingUserMessageService' || token === 'PendingUserMessageService') {
        return mockPendingUserMessageService;
      }
      return mockPendingUserMessageService; // Default to pending message service for this test
    }),
    register: jest.fn(),
    registerSingleton: jest.fn(),
    isRegistered: jest.fn().mockReturnValue(false),
  },
  injectable: () => (target: any) => target,
  singleton: () => (target: any) => target,
  inject: () => () => {},
}));

// Mock chat-history-service to break Electron chain
jest.mock('../../../../chat/chat-history-service', () => ({
  updateSessionAgentMode: jest.fn().mockResolvedValue(undefined),
  updateSessionVoiceMode: jest.fn().mockResolvedValue(undefined),
  getSessionConfig: jest.fn().mockResolvedValue({}),
  loadConversationHistory: jest.fn().mockResolvedValue([]),
}));

// Mock default-agent-service to break import chain
jest.mock('../../../../agent/default-agent-service', () => ({
  ensureDefaultAgentsExist: jest.fn(),
  DEFAULT_AGENTS: [],
}));

// Mock system-settings-service
jest.mock('../../../../system-settings-service', () => ({
  SystemSettingsService: class {
    getSettings() { return {}; }
    updateSettings() {}
  },
}));

// Mock PathManager
jest.mock('../../../../../utils/path-manager', () => ({
  PathManager: {
    getUserDataPath: jest.fn(() => '/tmp/test-user-data'),
    getSessionsPath: jest.fn(() => '/tmp/test-sessions'),
    getAgentsPath: jest.fn(() => '/tmp/test-agents'),
    getLogsPath: jest.fn(() => '/tmp/test-logs'),
    getToolsPath: jest.fn(() => '/tmp/test-tools'),
  },
}));

// Mock fs module
jest.mock('fs', () => {
  const actualFs = jest.requireActual('fs') as typeof import('fs');
  return {
    ...actualFs,
    existsSync: jest.fn().mockReturnValue(false),
    mkdirSync: jest.fn(),
    writeFileSync: jest.fn(),
    readFileSync: jest.fn().mockReturnValue('[]'),
    appendFileSync: jest.fn(),
    readdirSync: jest.fn().mockReturnValue([]),
    statSync: jest.fn().mockReturnValue({ isDirectory: () => false, mtime: new Date() }),
  };
});

// Mock the invokeSessionHidden function
const mockInvokeSessionHidden = jest.fn();
jest.mock('../../../../chat/chat-orchestrator-service', () => ({
  invokeSessionHidden: (...args: unknown[]) => mockInvokeSessionHidden(...args),
  invokeSession: jest.fn().mockResolvedValue(true),
  setSessionAutoApproveTools: jest.fn().mockResolvedValue(undefined),
  ChatOrchestratorService: class {
    invokeSession = jest.fn();
  },
}));

// Mock chat-history-service (local)
jest.mock('./chat-history-service', () => ({
  loadConversationHistory: jest.fn().mockResolvedValue([]),
  formatConversationHistory: jest.fn().mockReturnValue(''),
}));

// Mock file-tool-service
jest.mock('../../file/file-tool-service', () => ({
  inferMimeTypeFromPath: jest.fn().mockReturnValue('text/plain'),
}));

import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import type { AgentConfig, Provider, CallToolResult } from '@aglit-ai/types';

// Type definitions for mocked dependencies
type MockAgentManagementService = {
  getAgent: jest.Mock;
};

type MockSessionManager = {
  createSession: jest.Mock;
  getSession: jest.Mock;
  assertSessionExists: jest.Mock;
};

type MockChatOrchestratorService = {
  invokeSession: jest.Mock;
};

type MockChatHistoryTool = {
  execute: jest.Mock;
};

type ToolExecutionContext = {
  agentId: string;
  sessionId?: string;
};

describe('ChatTool', () => {
  // We'll dynamically import the ChatTool after mocks are set up
  let ChatTool: any;
  let chatTool: any;
  let mockAgentService: MockAgentManagementService;
  let mockSessionManager: MockSessionManager;
  let mockSessionOrchestrator: MockChatOrchestratorService;
  let mockChatHistoryTool: MockChatHistoryTool;

  const mockAgentConfig: AgentConfig = {
    id: 'test-agent',
    name: 'Test Agent',
    systemPrompt: 'You are a test agent',
    version: 1,
    providerSettings: {
      chatProvider: 'gemini' as Provider,
      chatModel: 'gemini-2.0-flash',
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    // Mock AgentManagementService
    mockAgentService = {
      getAgent: jest.fn().mockResolvedValue(mockAgentConfig),
    };

    // Mock SessionManager
    mockSessionManager = {
      createSession: jest.fn().mockResolvedValue({
        sessionId: 'test-session-123',
        sessionPath: '/tmp/test-sessions/test-session-123',
      }),
      getSession: jest.fn().mockResolvedValue(null),
      assertSessionExists: jest.fn().mockResolvedValue(undefined),
    };

    // Mock ChatOrchestratorService
    mockSessionOrchestrator = {
      invokeSession: jest.fn().mockResolvedValue(true),
    };

    // Mock ChatHistoryTool
    mockChatHistoryTool = {
      execute: jest.fn().mockResolvedValue({
        content: [{ type: 'text', text: 'History result' }],
        isError: false,
      }),
    };

    // Dynamically import ChatTool after mocks are set up
    const chatToolModule = await import('./chat-tool');
    ChatTool = chatToolModule.ChatTool;

    // Create ChatTool instance
    chatTool = new ChatTool(
      mockAgentService as any,
      mockSessionManager as any,
      mockSessionOrchestrator as any,
      mockChatHistoryTool as any
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('hidden mode', () => {
    it('should detect hidden session_id and route to invokeHidden', async () => {
      // Set up mock to return a successful response
      mockInvokeSessionHidden.mockResolvedValue({
        success: true,
        response: 'This is the LLM response',
      });

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'What is the weather?',
          session_id: 'hidden',
          agent_id: 'test-agent',
        },
        { agentId: 'root-agent' }
      );

      // Verify invokeSessionHidden was called
      expect(mockInvokeSessionHidden).toHaveBeenCalledTimes(1);
      expect(mockInvokeSessionHidden).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'gemini',
          agentId: 'test-agent',
          query: 'What is the weather?',
          model: 'gemini-2.0-flash',
        })
      );

      // Verify response
      expect(result.isError).toBe(false);
      expect(result.content).toEqual([
        { type: 'text', text: 'This is the LLM response' },
      ]);
      expect((result as any)._meta?.hidden).toBe(true);
    });

    it('should return error when hidden invocation fails', async () => {
      mockInvokeSessionHidden.mockResolvedValue({
        success: false,
      });

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Test message',
          session_id: 'hidden',
          agent_id: 'test-agent',
        },
        { agentId: 'root-agent' }
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('failed'),
      });
    });

    it('should return error when hidden invocation has no response', async () => {
      mockInvokeSessionHidden.mockResolvedValue({
        success: true,
        response: undefined,
      });

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Test message',
          session_id: 'hidden',
          agent_id: 'test-agent',
        },
        { agentId: 'root-agent' }
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('no response'),
      });
    });

    it('should handle exceptions in hidden invocation', async () => {
      mockInvokeSessionHidden.mockRejectedValue(new Error('Network error'));

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Test message',
          session_id: 'hidden',
          agent_id: 'test-agent',
        },
        { agentId: 'root-agent' }
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('Network error'),
      });
    });

    it('should generate ephemeral session ID for hidden mode', async () => {
      mockInvokeSessionHidden.mockResolvedValue({
        success: true,
        response: 'OK',
      });

      await chatTool.execute(
        {
          action: 'send_message',
          message: 'Test',
          session_id: 'hidden',
          agent_id: 'test-agent',
        },
        { agentId: 'root-agent' }
      );

      // Verify the sessionId passed to invokeSessionHidden starts with 'hidden-'
      const call = mockInvokeSessionHidden.mock.calls[0][0] as { sessionId: string };
      expect(call.sessionId).toMatch(/^hidden-\d+-[a-z0-9]+$/);
    });
  });

  describe('action routing', () => {
    it('should require action parameter', async () => {
      const result: CallToolResult = await chatTool.execute(
        { message: 'Test' } as any,
        { agentId: 'test-agent' }
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('action is required'),
      });
    });

    it('should require message for send_message action', async () => {
      const result: CallToolResult = await chatTool.execute(
        { action: 'send_message' } as any,
        { agentId: 'test-agent' }
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('message is required'),
      });
    });

    it('should delegate history actions to ChatHistoryTool', async () => {
      const result: CallToolResult = await chatTool.execute(
        { action: 'list', agentId: 'test-agent' } as any,
        { agentId: 'root-agent' }
      );

      expect(mockChatHistoryTool.execute).toHaveBeenCalledTimes(1);
      expect(result.isError).toBe(false);
    });
  });

  describe('tool metadata', () => {
    it('should have correct id', () => {
      expect(chatTool.id).toBe('p1_chat');
    });

    it('should have correct name', () => {
      expect(chatTool.name).toBe('p1_chat');
    });

    it('should have correct displayName', () => {
      expect(chatTool.displayName).toBe('Chat');
    });

    it('should include System and Chat categories', () => {
      expect(chatTool.categories).toContain('System');
      expect(chatTool.categories).toContain('Chat');
    });
  });

  describe('queue_message action', () => {
    beforeEach(() => {
      mockPendingUserMessageService.queue.mockClear();
    });

    it('should queue a message successfully', async () => {
      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          session_id: 'test-session-123',
          message: 'Please do this next.',
        },
        { agentId: 'test-agent', sessionId: 'test-session-123' }
      );

      expect(result.isError).toBe(false);
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledTimes(1);
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'test-session-123',
        'Please do this next.'
      );
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('queued'),
      });
    });

    it('should require session_id for queue_message', async () => {
      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          message: 'Test message',
        } as any,
        { agentId: 'test-agent' }
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('session_id'),
      });
      expect(mockPendingUserMessageService.queue).not.toHaveBeenCalled();
    });

    it('should require message for queue_message', async () => {
      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          session_id: 'test-session-123',
        } as any,
        { agentId: 'test-agent', sessionId: 'test-session-123' }
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('message'),
      });
      expect(mockPendingUserMessageService.queue).not.toHaveBeenCalled();
    });

    it('should trim whitespace from message', async () => {
      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          session_id: 'test-session-123',
          message: '  Hello world  ',
        },
        { agentId: 'test-agent', sessionId: 'test-session-123' }
      );

      expect(result.isError).toBe(false);
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'test-session-123',
        'Hello world'
      );
    });

    it('should reject empty message after trimming', async () => {
      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          session_id: 'test-session-123',
          message: '   ',
        },
        { agentId: 'test-agent', sessionId: 'test-session-123' }
      );

      expect(result.isError).toBe(true);
      expect(mockPendingUserMessageService.queue).not.toHaveBeenCalled();
    });

    it('should use session_id from context if not provided in args', async () => {
      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          message: 'Context session message',
        } as any,
        { agentId: 'test-agent', sessionId: 'context-session-456' }
      );

      // Should use sessionId from context
      expect(result.isError).toBe(false);
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'context-session-456',
        'Context session message'
      );
    });

    it('should handle queue service errors gracefully', async () => {
      mockPendingUserMessageService.queue.mockImplementationOnce(() => {
        throw new Error('Queue service unavailable');
      });

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          session_id: 'test-session-123',
          message: 'Test message',
        },
        { agentId: 'test-agent', sessionId: 'test-session-123' }
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('Queue service unavailable'),
      });
    });
  });
});
