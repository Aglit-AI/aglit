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

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import { employeeReportContext } from '../../../../chat/employee-report-context';
import { withTaskContinuationAuthor } from '../../../../chat/task-continuation-author';
import { withScheduledTaskDispatch } from '../../../../chat/scheduled-task-dispatch';

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;

const TEST_APP_DATA_PATH = path.join(os.tmpdir(), 'test-app-data');
const TEST_USER_DATA_PATH = path.join(os.tmpdir(), 'test-user-data');
const TEST_SESSIONS_PATH = path.join(os.tmpdir(), 'test-sessions');
const TEST_AGENTS_PATH = path.join(os.tmpdir(), 'test-agents');
const TEST_LOGS_PATH = path.join(os.tmpdir(), 'test-logs');
const TEST_TOOLS_PATH = path.join(os.tmpdir(), 'test-tools');
const TEST_SESSION_PATH = path.join(TEST_SESSIONS_PATH, 'test-session-123');
const TEST_AUDIO_PATH = path.join(os.tmpdir(), 'test-audio.wav');

// Mock electron before any imports that might need it
jest.mock('electron', () => ({
  app: {
    getPath: jest.fn(() => TEST_APP_DATA_PATH),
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
jest.mock('../../../../remote/remote-access-service', () => ({
  RemoteAccessService: class {},
}));

// Task persistence and caller-origin lookup are service boundaries, not part of
// this chat delivery fixture. Keep it independent of workspace/hardware boot.
jest.mock('../../../../task/task-service', () => ({
  TaskService: class TaskService {},
}));
jest.mock('../../../../task/task-scheduler-service', () => ({
  TaskSchedulerService: class TaskSchedulerService {},
}));
jest.mock('../../../../chat/message-origin-runtime', () => ({
  resolveMessageOrigin: jest.fn().mockResolvedValue(undefined),
}));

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
  consumeAllEntries: jest.fn().mockReturnValue([]),
  restoreEntries: jest.fn(),
  peek: jest.fn(),
};
const mockLogUserMessage = jest.fn().mockResolvedValue(undefined);
class MockChatHistoryService {
  logUserMessage = mockLogUserMessage;
}
const mockSessionTodoService = {
  checkCanFinalize: jest.fn().mockResolvedValue({ canFinalize: true }),
};
const mockTaskService = {
  getTaskForLifecycle: jest.fn().mockResolvedValue(null),
  resolveTaskByTicketId: jest.fn().mockResolvedValue(null),
  getTaskForExecution: jest.fn().mockResolvedValue(null),
  resolveTaskBySessionId: jest.fn().mockResolvedValue(null),
  ensureTaskForChatSession: jest.fn(async (params: any) => ({
    taskId: params.taskId || `task-${params.sessionId}`,
    taskSequenceId: 'AGLE-TEST',
    workspaceId: params.workspaceId || null,
  })),
};
const mockTaskSchedulerService = {
  resumePausedTaskRunForSession: jest.fn().mockResolvedValue(null),
};
const mockSystemSettingsService = {
  getSettings: jest.fn().mockResolvedValue({}),
};
const mockEmailRelayService = {
  getSessionRelayTarget: jest.fn(),
  transferSessionRelayTarget: jest.fn(),
  createWorkspaceLink: jest.fn(),
  createAuditLink: jest.fn(),
  postSessionMessage: jest.fn(),
};

// Mock tsyringe container
jest.mock('tsyringe', () => ({
  container: {
    resolve: jest.fn((token: any) => {
      if (token?.name === 'PendingUserMessageService' || token === 'PendingUserMessageService') {
        return mockPendingUserMessageService;
      }
      if (
        token === MockChatHistoryService ||
        token?.name === 'ChatHistoryService' ||
        token?.name === 'MockChatHistoryService' ||
        token === 'ChatHistoryService'
      ) {
        return new MockChatHistoryService();
      }
      if (token?.name === 'TaskSchedulerService' || token === 'TaskSchedulerService') {
        return mockTaskSchedulerService;
      }
      if (token?.name === 'SystemSettingsService' || token === 'SystemSettingsService') {
        return mockSystemSettingsService;
      }
      if (token?.name === 'SessionTodoService' || token === 'SessionTodoService') {
        return mockSessionTodoService;
      }
      if (token?.name === 'TaskService' || token === 'TaskService') {
        return mockTaskService;
      }
      if (token?.name === 'RemoteAccessService') {
        return { getRegisteredDeviceId: jest.fn().mockResolvedValue('registered-device') };
      }
      if (token?.name === 'TaskEmailRelayService' || token === 'TaskEmailRelayService') {
        return mockEmailRelayService;
      }
      if (
        token?.name === 'LiveStreamControllerService' ||
        token === 'LiveStreamControllerService'
      ) {
        return {
          getStreamState: jest.fn(() => ({})),
          publishEvent: jest.fn().mockResolvedValue(undefined),
        };
      }
      return mockPendingUserMessageService; // Default to pending message service for this test
    }),
    register: jest.fn(),
    registerSingleton: jest.fn(),
    isRegistered: jest.fn().mockReturnValue(false),
  },
  delay: jest.fn((token: any) => token),
  injectable: () => (target: any) => target,
  singleton: () => (target: any) => target,
  inject: () => () => {},
}));

// Mock chat-history-service to break Electron chain
jest.mock('../../../../task/task-email-relay-service', () => ({
  TaskEmailRelayService: class TaskEmailRelayService {},
}));
jest.mock('../../../../task/task-scheduler-service', () => ({
  TaskSchedulerService: class TaskSchedulerService {},
}));
jest.mock('../../../../task/task-service', () => ({
  TaskService: class TaskService {},
}));
jest.mock('../../../../agent/system/root-agent', () => ({ ROOT_AGENT_ID: 'root-agent' }));
jest.mock('../../../../workspace/workspace-service', () => ({
  WorkspaceService: class WorkspaceService {},
}));
jest.mock('../../../../voice/voice-stt-service', () => ({
  writeWavFile: jest.fn(),
}));
jest.mock('../../../../voice/cartesia-speech-service', () => ({
  resolveVoiceAndLanguage: jest.fn(),
  synthesizeCartesiaToFile: jest.fn(),
}));

jest.mock('../../../../chat/chat-history-service', () => ({
  ChatHistoryService: MockChatHistoryService,
  updateSessionAgentMode: jest.fn().mockResolvedValue(undefined),
  updateSessionPrewarmState: jest.fn().mockResolvedValue(undefined),
  updateSessionVoiceMode: jest.fn().mockResolvedValue(undefined),
  readSessionConfig: jest.fn().mockReturnValue(null),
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
    getSettings() {
      return {};
    }
    updateSettings() {}
  },
}));

// Mock PathManager
jest.mock('../../../../../utils/path-manager', () => ({
  PathManager: {
    getUserDataPath: jest.fn(() => TEST_USER_DATA_PATH),
    getSessionsPath: jest.fn(() => TEST_SESSIONS_PATH),
    getAgentsPath: jest.fn(() => TEST_AGENTS_PATH),
    getLogsPath: jest.fn(() => TEST_LOGS_PATH),
    getToolsPath: jest.fn(() => TEST_TOOLS_PATH),
    getActiveProviderInvocationsDir: jest.fn(() =>
      path.join(TEST_USER_DATA_PATH, 'runtime', 'active-provider-invocations')
    ),
    getCloudflaredBinaryCandidates: jest.fn(() => []),
    findWorkspaceRoot: jest.fn(() => null),
  },
}));

// Mock fs module
jest.mock('fs', () => {
  const actualFs = jest.requireActual('fs') as typeof import('fs');
  return {
    ...actualFs,
    promises: {
      ...actualFs.promises,
      stat: jest.fn().mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' })),
    },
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
const mockResolveCodexNativeSessionId = jest.fn().mockReturnValue(null);
const mockHasSessionTimelineEntries = jest.fn().mockReturnValue(false);
const mockIsSessionPersistentlyTerminal = jest.fn().mockReturnValue(false);
const globalSessionSubscribers = new Set<
  (sessionId: string, agentId: string | undefined, event: Record<string, unknown>) => void
>();
const emitGlobalSessionEvent = (
  sessionId: string,
  agentId: string | undefined,
  event: Record<string, unknown>
) => {
  for (const subscriber of globalSessionSubscribers) {
    subscriber(sessionId, agentId, event);
  }
};
jest.mock('../../../../chat/chat-orchestrator-service', () => ({
  invokeSessionHidden: (...args: unknown[]) => mockInvokeSessionHidden(...args),
  invokeSession: jest.fn().mockResolvedValue(true),
  getActiveProviderInvocations: jest.fn().mockReturnValue([]),
  hasProviderInvocationOwnerForSession: jest.fn().mockReturnValue(false),
  isSessionProviderExplicitlyReleased: jest.fn().mockReturnValue(false),
  hasLiveInvocationForSession: jest.fn().mockReturnValue(false),
  replaceMismatchedProviderInvocation: jest.fn().mockResolvedValue(undefined),
  emitEventToSession: (sessionId: string, event: Record<string, unknown>) =>
    emitGlobalSessionEvent(sessionId, undefined, event),
  extractLatestCodexSessionIdFromLog: (...args: unknown[]) =>
    mockResolveCodexNativeSessionId(...args),
  markSessionAsFinalized: jest.fn(),
  clearFinalizedFlag: jest.fn(),
  clearClarificationFlag: jest.fn(),
  clearUserCancelledFlag: jest.fn(),
  wasSessionFinalized: jest.fn().mockReturnValue(false),
  wasSessionClarificationRequested: jest.fn().mockReturnValue(false),
  wasSessionUserCancelled: jest.fn().mockReturnValue(false),
  subscribeToGlobalSessionEvents: (subscriber: any) => globalSessionSubscribers.add(subscriber),
  unsubscribeFromGlobalSessionEvents: (subscriber: any) =>
    globalSessionSubscribers.delete(subscriber),
  setSessionAutoApproveTools: jest.fn().mockResolvedValue(undefined),
  ChatOrchestratorService: class {
    invokeSession = jest.fn();
  },
}));

jest.mock('../../../../chat/session-lifecycle-state-service', () => ({
  isSessionPersistentlyTerminal: (...args: unknown[]) => mockIsSessionPersistentlyTerminal(...args),
}));

jest.mock('../../../../chat/session-timeline-log', () => {
  const actual = jest.requireActual('../../../../chat/session-timeline-log') as Record<
    string,
    unknown
  >;
  return {
    ...actual,
    appendSessionTimelineEntry: jest.fn(),
    hasSessionTimelineEntries: (...args: unknown[]) => mockHasSessionTimelineEntries(...args),
    readRecentSessionTimelineEntries: jest.fn().mockReturnValue([]),
  };
});

// Mock chat-history-service (local)
jest.mock('./chat-history-service', () => ({
  loadConversationHistory: jest.fn().mockResolvedValue([]),
  formatConversationHistory: jest.fn().mockReturnValue(''),
}));

// Mock file-tool-service
jest.mock('../../file/file-tool-service', () => ({
  inferMimeTypeFromPath: jest.fn().mockReturnValue('text/plain'),
  normalizeInputPath: jest.fn((value: string) => value),
}));

// Mock WebSocket for audio send_message
jest.mock('ws', () => {
  type Listener = (...args: any[]) => void;
  class MockWebSocket {
    listeners: Record<string, Listener[]> = {};
    readyState = 1;
    constructor(_url: string) {
      setTimeout(() => {
        this.emit('open');
      }, 0);
    }
    on(event: string, handler: Listener) {
      if (!this.listeners[event]) this.listeners[event] = [];
      this.listeners[event].push(handler);
    }
    send(data: any) {
      if (typeof data !== 'string') {
        return;
      }
      let parsed: any;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      if (parsed?.type === 'config') {
        setTimeout(() => {
          this.emit(
            'message',
            JSON.stringify({
              type: 'transcription',
              text: 'Play black pink at Coachella on Youtube',
            })
          );
          this.emit('message', JSON.stringify({ type: 'llm_start' }));
          this.emit(
            'message',
            JSON.stringify({ type: 'llm_end', text: 'Playing Blackpink at Coachella on YouTube.' })
          );
          this.emit('message', JSON.stringify({ type: 'tts_start', format: 'wav' }));
          this.emit('message', Buffer.from(buildTestWavBuffer()), true);
          this.emit('message', JSON.stringify({ type: 'tts_end', format: 'wav' }));
        }, 0);
      }
    }
    close() {
      this.emit('close');
    }
    emit(event: string, ...args: any[]) {
      const handlers = this.listeners[event];
      if (!handlers) return;
      handlers.forEach(handler => handler(...args));
    }
  }

  function buildTestWavBuffer() {
    const sampleRate = 16000;
    const samples = sampleRate / 10;
    const pcm = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i += 1) {
      pcm.writeInt16LE(0, i * 2);
    }
    const header = Buffer.alloc(44);
    header.write('RIFF', 0);
    header.writeUInt32LE(36 + pcm.length, 4);
    header.write('WAVE', 8);
    header.write('fmt ', 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36);
    header.writeUInt32LE(pcm.length, 40);
    return Buffer.concat([header, pcm]);
  }

  return { WebSocket: MockWebSocket };
});

import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals';
import type { AgentConfig, Provider, CallToolResult } from '@aglit-ai/types';

// Type definitions for mocked dependencies
type MockAgentManagementService = {
  getAgent: jest.Mock;
  sendAgentMessagePushNotification: jest.Mock;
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
    mockPendingUserMessageService.consumeAllEntries.mockReset().mockReturnValue([]);
    globalSessionSubscribers.clear();
    mockHasSessionTimelineEntries.mockReset();
    mockHasSessionTimelineEntries.mockReturnValue(false);
    mockResolveCodexNativeSessionId.mockReset();
    mockResolveCodexNativeSessionId.mockReturnValue(null);
    mockIsSessionPersistentlyTerminal.mockReset();
    mockIsSessionPersistentlyTerminal.mockReturnValue(false);
    mockSystemSettingsService.getSettings.mockResolvedValue({});
    mockSessionTodoService.checkCanFinalize.mockResolvedValue({ canFinalize: true });
    mockEmailRelayService.getSessionRelayTarget.mockReset();
    mockEmailRelayService.getSessionRelayTarget.mockReturnValue(null);
    mockEmailRelayService.transferSessionRelayTarget.mockReset();
    mockEmailRelayService.createWorkspaceLink.mockReset();
    mockEmailRelayService.createWorkspaceLink.mockResolvedValue(null);
    mockEmailRelayService.createAuditLink.mockReset();
    mockEmailRelayService.createAuditLink.mockResolvedValue(null);
    mockEmailRelayService.postSessionMessage.mockReset();
    mockEmailRelayService.postSessionMessage.mockResolvedValue({ sent: true });
    const chatOrchestratorModule = await import('../../../../chat/chat-orchestrator-service');
    (chatOrchestratorModule.invokeSession as jest.Mock).mockResolvedValue(true);
    (chatOrchestratorModule.hasProviderInvocationOwnerForSession as jest.Mock)
      .mockReset()
      .mockReturnValue(false);
    (chatOrchestratorModule.isSessionProviderExplicitlyReleased as jest.Mock)
      .mockReset()
      .mockReturnValue(false);
    (chatOrchestratorModule.wasSessionFinalized as jest.Mock).mockReturnValue(false);
    (chatOrchestratorModule.wasSessionClarificationRequested as jest.Mock).mockReturnValue(false);
    (chatOrchestratorModule.wasSessionUserCancelled as jest.Mock).mockReturnValue(false);

    // Mock AgentManagementService
    mockAgentService = {
      getAgent: jest.fn().mockResolvedValue(mockAgentConfig),
      sendAgentMessagePushNotification: jest.fn().mockResolvedValue(undefined),
      resolvePendingApprovalFromUserMessage: jest.fn().mockResolvedValue({
        handled: false,
        success: false,
      }),
    };

    // Mock SessionManager
    mockSessionManager = {
      createSession: jest.fn().mockResolvedValue({
        sessionId: 'test-session-123',
        sessionPath: TEST_SESSION_PATH,
      }),
      initializeSession: jest.fn().mockResolvedValue(TEST_SESSION_PATH),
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

  describe('task chat selectors', () => {
    beforeEach(() => {
      jest.spyOn(chatTool, 'resolveExistingSession').mockReturnValue(null);
      jest.spyOn(chatTool, 'resolveNewChatWorkspaceId').mockResolvedValue('workspace');
      jest.spyOn(chatTool, 'resolveTaskService').mockReturnValue({
        getTaskForLifecycle: jest.fn(async (id: string) => id === 'task' ? {
          id: 'task', workspaceId: 'workspace', chatSessionId: 'original-session',
          sequence: { tool: { config: { agentId: 'test-agent' } } },
        } : null),
        resolveTaskByTicketId: jest.fn(async () => null),
      });
      jest.spyOn(chatTool, 'assertSessionExists').mockReturnValue(TEST_SESSION_PATH);
    });

    it('routes get by task_id to the bound session and owner', async () => {
      const result = await chatTool.execute({ action: 'get', task_id: 'task' });
      expect(result.isError).toBe(false);
      expect(mockChatHistoryTool.execute).toHaveBeenCalledWith(expect.objectContaining({
        action: 'get', task_id: 'task', session_id: 'original-session', agent_id: 'test-agent',
      }), undefined);
      expect(mockSessionManager.createSession).not.toHaveBeenCalled();
    });

    it('normalizes a task UUID in session_id before message dispatch', async () => {
      const send = jest.spyOn(chatTool, 'sendMessage').mockResolvedValue({ isError: false, content: [] });
      await chatTool.execute({ action: 'send_message', session_id: 'task', message: 'Follow up' });
      expect(send).toHaveBeenCalledWith(expect.objectContaining({
        session_id: 'original-session', agent_id: 'test-agent', message: 'Follow up',
      }), undefined);
      expect(mockSessionManager.createSession).not.toHaveBeenCalled();
    });

    it('rejects a missing bound session before any dispatch', async () => {
      jest.spyOn(chatTool, 'assertSessionExists').mockImplementation(() => { throw new Error('Missing bound chat'); });
      const send = jest.spyOn(chatTool, 'sendMessage');
      const result = await chatTool.execute({ action: 'send_message', task_id: 'task', message: 'Follow up' });
      expect(result.isError).toBe(true);
      expect(send).not.toHaveBeenCalled();
      expect(mockSessionManager.createSession).not.toHaveBeenCalled();
    });

    it('rejects conflicting task and session selectors before history actions', async () => {
      const result = await chatTool.execute({ action: 'get', task_id: 'task', session_id: 'another-chat' });
      expect(result.isError).toBe(true);
      expect(mockChatHistoryTool.execute).not.toHaveBeenCalled();
    });
  });

  it('derives delegated task titles from the embedded user request', () => {
    const title = chatTool.deriveTaskChatTitle(
      [
        'You are being invoked via `p1_system_chat`. Answer the request below using the embedded attachments as context.',
        '',
        'User Request:',
        'Fix flickering new chat page on mobile app',
        '',
        'Respond with the best possible answer referencing the attachments when helpful.',
      ].join('\n')
    );

    expect(title).toBe('Fix flickering new chat page on mobile app');
  });

  it('persists a manager continuation as an authored message while retaining employee run ownership', async () => {
    const { withTaskContinuationAuthor } =
      await import('../../../../chat/task-continuation-author');
    jest
      .spyOn(chatTool, 'resolveExistingSession')
      .mockReturnValue({ agentId: 'test-agent', sessionPath: TEST_SESSION_PATH });
    const author = {
      kind: 'agent' as const,
      id: 'aglit-mike-agent',
      displayName: 'Mike',
      role: 'manager',
    };
    const context = withTaskContinuationAuthor(
      {
        agentId: 'test-agent',
        sessionId: 'test-session-123',
        metadata: {
          taskId: 'existing-task',
          taskRunId: 'existing-run',
          explicitTaskContinuation: true,
        },
      },
      author
    );
    const result = await chatTool.execute(
      {
        action: 'queue_message',
        agent_id: 'test-agent',
        session_id: 'test-session-123',
        message: 'Report the remaining validation result.',
        resume_inactive_session: false,
      },
      context
    );
    expect(result.isError).toBe(false);
    expect(mockLogUserMessage).toHaveBeenCalledWith(
      'test-session-123',
      'test-agent',
      expect.objectContaining({
        content: 'Report the remaining validation result.',
        metadata: expect.objectContaining({ source: 'manager_task_follow_up', author }),
      })
    );
    const logged = mockLogUserMessage.mock.calls.at(-1)?.[2];
    expect(logged.metadata.hiddenFromConversation).toBeUndefined();
    expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
      'test-session-123',
      expect.stringContaining('Report the remaining validation result.'),
      expect.objectContaining({ hiddenFromConversation: true, source: 'agent_coordination' })
    );
    expect(context.agentId).toBe('test-agent');
    expect(context.sessionId).toBe('test-session-123');
  });

  it('attributes reviewer follow-ups without presenting them as human messages', async () => {
    await expect(
      chatTool.getMessageAuthorMetadata('test-agent', {
        agentId: 'test-agent',
        metadata: { completionProofFollowUp: true, userInitiated: true },
      })
    ).resolves.toEqual({
      author: {
        kind: 'agent',
        id: 'completion-proof-verifier',
        displayName: 'Completion check',
        role: 'reviewer',
      },
    });
  });

  it('uses registered agent presentation for a cross-agent chat input', async () => {
    mockAgentService.getAgent.mockResolvedValue({ id: 'other-agent', name: 'Maya' });
    await expect(
      chatTool.getMessageAuthorMetadata('test-agent', { agentId: 'other-agent' })
    ).resolves.toEqual({ author: { kind: 'agent', id: 'other-agent', displayName: 'Maya' } });
    await expect(
      chatTool.getMessageAuthorMetadata('test-agent', {
        agentId: 'other-agent',
        metadata: { userInitiated: true },
      })
    ).resolves.toEqual({});
  });

  it('attributes scheduler launch to its registered agent and canonical task run', async () => {
    mockAgentService.getAgent.mockResolvedValue({ id: 'test-agent', name: 'Agle' });
    const context = withScheduledTaskDispatch(
      { sessionId: 'hidden', metadata: { taskId: 'original-task', taskRunId: 'run' } },
      {
        id: 'original-task', name: 'Diagnose Chrome native host disconnection',
        ticketId: 'AGLI-2717', workspaceId: 'workspace', kind: 'task',
      } as any,
      'test-agent',
      'scheduled-task-session'
    );
    await expect(chatTool.getMessageAuthorMetadata('test-agent', context, 'scheduled-task-session'))
      .resolves.toEqual({ author: {
        kind: 'agent', id: 'test-agent', displayName: 'Agle',
        origin: {
          agentId: 'test-agent', sessionId: 'scheduled-task-session', deviceId: 'registered-device',
          workspaceId: 'workspace', kind: 'task', title: 'Diagnose Chrome native host disconnection',
          taskId: 'original-task', ticketId: 'AGLI-2717',
        },
      } });
    // Serializable task IDs alone are not scheduler provenance.
    await expect(chatTool.getMessageAuthorMetadata('test-agent', JSON.parse(JSON.stringify(context))))
      .resolves.toEqual({});
    const manager = { kind: 'agent' as const, id: 'manager', displayName: 'Mike', role: 'manager' };
    await expect(chatTool.getMessageAuthorMetadata('test-agent', withTaskContinuationAuthor(context, manager)))
      .resolves.toEqual({ author: manager });
  });

  it('notifies for an agent message to another chat but not a user message', async () => {
    chatTool.notifyAgentToAgentMessage(
      'brian-agent',
      'Brian',
      'brian-chat',
      'Please review the screenshot.',
      { author: { kind: 'agent', id: 'milly-agent', displayName: 'Milly' } }
    );
    chatTool.notifyAgentToAgentMessage('brian-agent', 'Brian', 'brian-chat', 'Thanks', {
      author: { kind: 'user', id: 'owner@aglit.ai', displayName: 'Owner' },
    });
    expect(mockAgentService.sendAgentMessagePushNotification).toHaveBeenCalledTimes(1);
    expect(mockAgentService.sendAgentMessagePushNotification).toHaveBeenCalledWith(
      'brian-agent',
      'Brian',
      'brian-chat',
      'Milly',
      'Please review the screenshot.'
    );
  });

  it('persists the authenticated human author for a user-initiated follow-up', async () => {
    await expect(
      chatTool.getMessageAuthorMetadata('test-agent', {
        agentId: 'test-agent',
        metadata: {
          userInitiated: true,
          remoteAuth: { userEmail: 'allen@aglit.ai' },
        },
      })
    ).resolves.toEqual({
      author: { kind: 'user', id: 'allen@aglit.ai', displayName: 'Allen' },
    });
  });

  it.each(['queue_message', 'send_message'])(
    '%s attributes an authenticated local SDK operator separately from the device agent',
    async action => {
      jest
        .spyOn(chatTool, 'resolveExistingSession')
        .mockReturnValue({ agentId: 'test-agent', sessionPath: TEST_SESSION_PATH });
      jest.spyOn(chatTool, 'assertSessionExists').mockReturnValue(TEST_SESSION_PATH);
      jest.spyOn(chatTool, 'sessionExists').mockReturnValue(true);
      mockHasSessionTimelineEntries.mockReturnValue(true);
      mockAgentService.getAgent.mockImplementation(async (id: string) => ({
        id,
        name: id === 'other-agent' ? 'Maya' : 'Recipient',
      }));
      const result = await chatTool.execute(
        {
          action,
          agent_id: 'test-agent',
          session_id: 'test-session-123',
          message: 'Review the result',
          resume_inactive_session: false,
          ...(action === 'send_message' ? { completion_mode: 'queued' } : {}),
        },
        {
          agentId: 'other-agent',
          sessionId: 'sender-session',
          metadata: { userInitiated: true, localSdkOperator: true },
        }
      );
      expect(result.isError).toBe(false);
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'test-session-123',
        expect.stringContaining(
          '"sender":{"kind":"agent","name":"Local SDK operator","role":"operator"}'
        ),
        expect.anything()
      );
    }
  );

  it('does not infer a human sender from an unverified delivery flag or supplied author', async () => {
    await expect(
      chatTool.getMessageAuthorMetadata('test-agent', {
        metadata: {
          userInitiated: true,
          author: { kind: 'user', id: 'allen@aglit.ai', displayName: 'Allen' },
        },
      })
    ).resolves.toEqual({});
  });

  it('gives only a verified manager scoped decision authority', async () => {
    const { withTaskContinuationAuthor } =
      await import('../../../../chat/task-continuation-author');
    for (const role of ['manager', 'teammate']) {
      const context = withTaskContinuationAuthor(
        { id: 'continuation', agentId: 'test-agent' },
        {
          kind: 'agent',
          id: 'sender-agent',
          displayName: role === 'manager' ? 'Mike' : 'Miki',
          role,
        }
      );
      const message = await chatTool.prepareAttributedMessage(
        'Check',
        'test-agent',
        'test-session',
        null,
        context
      );
      expect(message.includes('authenticated assigned manager')).toBe(role === 'manager');
      expect(message).toContain(role === 'manager' ? 'Mike' : 'Miki');
    }
  });

  it('attributes reviewer feedback to the configured workspace profile', async () => {
    const author = {
      kind: 'agent',
      id: 'completion-reviewer-scoped',
      displayName: 'Quality (Reviewer)',
      role: 'reviewer',
    };
    await expect(
      chatTool.getMessageAuthorMetadata('test-agent', {
        agentId: 'test-agent',
        metadata: { completionProofFollowUp: true, reviewerAuthor: author, userInitiated: true },
      })
    ).resolves.toEqual({ author });
  });

  describe('coordination ownership isolation', () => {
    it('attributes same-agent messages from another session without relabeling human input', async () => {
      mockAgentService.getAgent.mockResolvedValue({ id: 'test-agent', name: 'Agle' });
      const context = { agentId: 'test-agent', sessionId: 'sender-session' };
      await expect(
        chatTool.getMessageAuthorMetadata('test-agent', context, 'recipient-session')
      ).resolves.toEqual({ author: { kind: 'agent', id: 'test-agent', displayName: 'Agle' } });
      await expect(
        chatTool.getMessageAuthorMetadata(
          'test-agent',
          {
            ...context,
            metadata: { userInitiated: true },
          },
          'recipient-session'
        )
      ).resolves.toEqual({ author: { kind: 'agent', id: 'test-agent', displayName: 'Agle' } });
    });

    it.each(['queue_message', 'send_message'])(
      '%s preserves recipient task ownership without restarting its provider',
      async action => {
        const { invokeSession, clearFinalizedFlag, clearClarificationFlag } =
          await import('../../../../chat/chat-orchestrator-service');
        const persistIdentity = jest.spyOn(chatTool, 'persistTaskRuntimeIdentity');
        jest.spyOn(chatTool, 'resolveExistingSession').mockReturnValue({
          agentId: 'test-agent',
          sessionPath: TEST_SESSION_PATH,
        });
        jest.spyOn(chatTool, 'assertSessionExists').mockReturnValue(TEST_SESSION_PATH);
        jest.spyOn(chatTool, 'sessionExists').mockReturnValue(true);
        mockAgentService.getAgent.mockResolvedValue({ ...mockAgentConfig, name: 'Agle' });
        mockHasSessionTimelineEntries.mockReturnValue(true);
        const result = await chatTool.execute(
          {
            action,
            agent_id: 'test-agent',
            session_id: 'test-session-123',
            message: 'The shared verification slot is ready.',
          },
          {
            agentId: 'test-agent',
            sessionId: 'sender-session',
            metadata: {
              taskId: 'sender-task',
              taskRunId: 'sender-run',
              taskRunOwnerId: 'sender-owner',
              hiddenFromConversation: true,
            },
          }
        );
        expect(result).toEqual(expect.objectContaining({ isError: false }));
        expect(persistIdentity).not.toHaveBeenCalled();
        expect(invokeSession).not.toHaveBeenCalled();
        expect(clearFinalizedFlag).not.toHaveBeenCalled();
        expect(clearClarificationFlag).not.toHaveBeenCalled();
        const attributedMessage = expect.objectContaining({
          metadata: expect.objectContaining({
            author: { kind: 'agent', id: 'test-agent', displayName: 'Agle' },
          }),
        });
        expect(mockLogUserMessage).toHaveBeenCalledWith(
          'test-session-123', 'test-agent', attributedMessage
        );
        expect(mockLogUserMessage.mock.calls.at(-1)?.[2].metadata.hiddenFromConversation).toBeUndefined();
        expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
          'test-session-123',
          expect.stringContaining('The shared verification slot is ready.'),
          expect.objectContaining({ source: 'agent_coordination', hiddenFromConversation: true })
        );
      }
    );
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
          disableTools: true,
        })
      );

      // Verify response
      expect(result.isError).toBe(false);
      expect(result.content).toEqual([{ type: 'text', text: 'This is the LLM response' }]);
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

    it('should use the hidden session ID for hidden mode', async () => {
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

      // Verify the sessionId passed to invokeSessionHidden is 'hidden'
      const call = mockInvokeSessionHidden.mock.calls[0][0] as { sessionId: string };
      expect(call.sessionId).toBe('hidden');
    });

    it('passes an explicit proof image to the hidden no-tools invocation', async () => {
      mockInvokeSessionHidden.mockResolvedValue({ success: true, response: 'OK' });

      await chatTool.execute(
        {
          action: 'send_message',
          message: 'Inspect this proof',
          session_id: 'hidden',
          agent_id: 'test-agent',
          image_attachment: {
            path: '/tmp/proof.png',
            mime_type: 'image/png',
          },
        },
        { agentId: 'root-agent' }
      );

      expect(mockInvokeSessionHidden).toHaveBeenCalledWith(
        expect.objectContaining({
          disableTools: true,
          imageAttachment: { path: '/tmp/proof.png', mimeType: 'image/png' },
        })
      );
    });

    it('should disable tools for codex hidden invocations', async () => {
      mockAgentService.getAgent.mockResolvedValueOnce({
        ...mockAgentConfig,
        providerSettings: {
          chatProvider: 'codex',
          chatModel: 'gpt-5',
        },
      });
      mockInvokeSessionHidden.mockResolvedValue({
        success: true,
        response: 'OK',
      });

      await chatTool.execute(
        {
          action: 'send_message',
          message: 'summarize this',
          session_id: 'hidden',
          agent_id: 'test-agent',
        },
        { agentId: 'root-agent' }
      );

      expect(mockInvokeSessionHidden).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'codex',
          disableTools: true,
        })
      );
    });

    it('should disable tools for claude hidden invocations', async () => {
      mockAgentService.getAgent.mockResolvedValueOnce({
        ...mockAgentConfig,
        providerSettings: {
          chatProvider: 'claude',
          chatModel: 'claude-sonnet-4-20250514',
        },
      });
      mockInvokeSessionHidden.mockResolvedValue({
        success: true,
        response: 'OK',
      });

      await chatTool.execute(
        {
          action: 'send_message',
          message: 'summarize this',
          session_id: 'hidden',
          agent_id: 'test-agent',
        },
        { agentId: 'root-agent' }
      );

      expect(mockInvokeSessionHidden).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'claude',
          disableTools: true,
        })
      );
    });
  });

  describe('audio send_message', () => {
    it('should run audio through voice pipeline and return stitched audio', async () => {
      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const audioPath = TEST_AUDIO_PATH;
      const pcm = Buffer.alloc(2);
      pcm.writeInt16LE(0, 0);
      const wavHeader = Buffer.alloc(44);
      wavHeader.write('RIFF', 0);
      wavHeader.writeUInt32LE(36 + pcm.length, 4);
      wavHeader.write('WAVE', 8);
      wavHeader.write('fmt ', 12);
      wavHeader.writeUInt32LE(16, 16);
      wavHeader.writeUInt16LE(1, 20);
      wavHeader.writeUInt16LE(1, 22);
      wavHeader.writeUInt32LE(16000, 24);
      wavHeader.writeUInt32LE(32000, 28);
      wavHeader.writeUInt16LE(2, 32);
      wavHeader.writeUInt16LE(16, 34);
      wavHeader.write('data', 36);
      wavHeader.writeUInt32LE(pcm.length, 40);
      const wavBuffer = Buffer.concat([wavHeader, pcm]);

      (fsModule.existsSync as jest.Mock).mockImplementation((target: string) =>
        target === audioPath ? true : false
      );
      (fsModule.readFileSync as jest.Mock).mockImplementation((target: string) =>
        target === audioPath ? wavBuffer : '[]'
      );

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          audio_path: audioPath,
          agent_id: 'test-agent',
          record_conversation_audio: true,
          include_input_audio: false,
          simulate_realtime: false,
        } as any,
        { agentId: 'test-agent' } as ToolExecutionContext
      );

      expect(result.isError).toBe(false);
      expect(result._meta?.transcript).toBe('Play black pink at Coachella on Youtube');
      expect(result._meta?.responseText).toBe('Playing Blackpink at Coachella on YouTube.');
      expect(result._meta?.conversationAudioPath).toBeDefined();
    });
  });

  describe('send_message follow-up', () => {
    it('should ignore a context-only sessionId when creating a new chat', async () => {
      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      const sessionPath = path.join(
        TEST_USER_DATA_PATH,
        'agents',
        'test-agent',
        'sessions',
        'context-seeded-session'
      );
      const conversationPath = path.join(sessionPath, 'conversation.jsonl');
      existsSyncMock.mockImplementation((target: string) => {
        if (target === sessionPath) return true;
        if (target === conversationPath) return false;
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });

      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);
      const generateSessionIdSpy = jest
        .spyOn(chatTool as any, 'generateSessionId')
        .mockReturnValue('generated-session');

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Start a new chat ignoring context session id',
          agent_id: 'test-agent',
          await_response: false,
        } as any,
        { agentId: 'root-agent', sessionId: 'context-seeded-session' }
      );

      expect(result.isError).toBe(false);
      expect(mockSessionManager.initializeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'generated-session',
        })
      );
      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'generated-session',
          provider: 'gemini',
        })
      );
      expect(result._meta?.sessionId).toBe('generated-session');

      scheduleSpy.mockRestore();
      generateSessionIdSpy.mockRestore();
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('keeps the initial scheduler task objective visible without exposing follow-up scaffolding', async () => {
      const schedule = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);
      const append = jest
        .spyOn(chatTool, 'appendConversationEntry')
        .mockImplementation(() => undefined);
      try {
        const result = await chatTool.execute(
          {
            action: 'send_message',
            agent_id: 'test-agent',
            create_session_id: 'scheduled-task-session',
            message: 'Preserve active chats during deployment.',
            completion_mode: 'queued',
          } as any,
          withScheduledTaskDispatch(
            { sessionId: 'hidden', metadata: { taskId: 'original-task', taskRunId: 'original-run' } },
            { id: 'original-task', name: 'Preserve active chats', ticketId: 'AGLI-2717', workspaceId: 'workspace' } as any,
            'test-agent',
            'scheduled-task-session'
          )
        );
        expect(result.isError).toBe(false);
        expect(append).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({
            role: 'user',
            content: 'Preserve active chats during deployment.',
            metadata: expect.objectContaining({
              sourceDetail: 'background_task_execution',
              author: expect.objectContaining({
                kind: 'agent', id: 'test-agent',
                origin: expect.objectContaining({ ticketId: 'AGLI-2717', taskId: 'original-task', sessionId: 'scheduled-task-session' }),
              }),
            }),
          }),
          expect.objectContaining({ sessionId: 'scheduled-task-session' })
        );
        expect(append.mock.calls[0][1].metadata?.hiddenFromConversation).not.toBe(true);
      } finally {
        schedule.mockRestore();
        append.mockRestore();
      }
    });

    it('persists the manager author on the initial employee task message', async () => {
      const { withTaskContinuationAuthor } =
        await import('../../../../chat/task-continuation-author');
      jest
        .spyOn(chatTool, 'resolveExistingSession')
        .mockReturnValue({ agentId: 'test-agent', sessionPath: TEST_SESSION_PATH });
      const author = {
        kind: 'agent' as const,
        id: 'aglit-mike-agent',
        displayName: 'Mike',
        role: 'manager',
      };
      const schedule = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);
      const append = jest
        .spyOn(chatTool, 'appendConversationEntry')
        .mockImplementation(() => undefined);
      try {
        const result = await chatTool.execute(
          {
            action: 'send_message',
            agent_id: 'test-agent',
            create_session_id: 'authored-task-session',
            message: 'Verify the delivered result.',
            completion_mode: 'queued',
          } as any,
          withTaskContinuationAuthor(
            {
              sessionId: 'hidden',
              metadata: { taskId: 'employee-task', taskRunId: 'employee-run' },
            },
            author
          )
        );
        expect(result.isError).toBe(false);
        expect(append).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({
            role: 'user',
            content: 'Verify the delivered result.',
            metadata: expect.objectContaining({ author }),
          }),
          expect.objectContaining({ agentId: 'test-agent', sessionId: 'authored-task-session' })
        );
        expect(append.mock.calls[0][1].metadata?.hiddenFromConversation).not.toBe(true);
        expect(schedule).toHaveBeenCalledWith(
          expect.objectContaining({
            agentId: 'test-agent',
            sessionId: 'authored-task-session',
          })
        );
      } finally {
        schedule.mockRestore();
        append.mockRestore();
      }
    });

    it('treats explicit await_final_message false as queued task handoff', async () => {
      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);
      const generateSessionIdSpy = jest
        .spyOn(chatTool as any, 'generateSessionId')
        .mockReturnValue('task-chat-session');

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Start task work in a chat and return immediately.',
          agent_id: 'test-agent',
          create_session_id: 'task-chat-session',
          await_final_message: false,
          enable_agent_mode: true,
        } as any,
        { agentId: 'root-agent', sessionId: 'task-run-session' }
      );

      expect(result.isError).toBe(false);
      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'task-chat-session',
          provider: 'gemini',
        })
      );
      expect(result._meta?.sessionId).toBe('task-chat-session');
      expect(result._meta?.completionMode).toBe('queued');

      scheduleSpy.mockRestore();
      generateSessionIdSpy.mockRestore();
    });

    it('should create a child session for delegated chats instead of reusing another agent context', async () => {
      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      const contextSessionPath = path.join(
        TEST_USER_DATA_PATH,
        'agents',
        'test-agent',
        'sessions',
        'context-seeded-session'
      );
      const contextConversationPath = path.join(contextSessionPath, 'conversation.jsonl');
      existsSyncMock.mockImplementation((target: string) => {
        if (target === contextSessionPath || target === contextConversationPath) return true;
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });

      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);
      const generateSessionIdSpy = jest
        .spyOn(chatTool as any, 'generateSessionId')
        .mockReturnValue('delegated-child-session');

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Delegate from a parent session',
          agentId: 'test-agent',
          await_response: false,
        } as any,
        {
          id: 'parent-tool-execution',
          agentId: 'root-agent',
          sessionId: 'context-seeded-session',
        } as ToolExecutionContext & { id: string }
      );

      expect(result.isError).toBe(false);
      expect(mockSessionManager.initializeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'delegated-child-session',
        })
      );
      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'delegated-child-session',
        })
      );
      expect(result._meta?.sessionId).toBe('delegated-child-session');
      expect(result._meta?.spawnedSubsession).toEqual({
        parentSessionId: 'context-seeded-session',
        parentAgentId: 'root-agent',
        parentToolExecutionId: 'parent-tool-execution',
        childSessionId: 'delegated-child-session',
        childAgentId: 'test-agent',
      });

      scheduleSpy.mockRestore();
      generateSessionIdSpy.mockRestore();
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('should pass p1_chat reasoning effort overrides into delegated invocations', async () => {
      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);
      const generateSessionIdSpy = jest
        .spyOn(chatTool as any, 'generateSessionId')
        .mockReturnValue('reasoning-session');

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Delegate with more thinking',
          agent_id: 'test-agent',
          reasoning_effort: 'high',
          await_response: false,
        } as any,
        { agentId: 'root-agent' }
      );

      expect(result.isError).toBe(false);
      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'reasoning-session',
          reasoningEffort: 'high',
        })
      );

      scheduleSpy.mockRestore();
      generateSessionIdSpy.mockRestore();
    });

    it('should reject explicit missing session_id instead of creating a new chat', async () => {
      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Follow up message',
          session_id: 'missing-session',
          agent_id: 'test-agent',
        } as any,
        { agentId: 'root-agent' }
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('does not exist'),
      });
    });

    it('should create a new chat using create_session_id', async () => {
      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('preferred-session')) {
          return false;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });

      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Start a new chat with a preferred id',
          create_session_id: 'preferred-session',
          agent_id: 'test-agent',
          await_response: false,
        } as any,
        { agentId: 'root-agent', sessionId: 'context-seeded-session' }
      );

      expect(result.isError).toBe(false);
      expect(mockSessionManager.initializeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'preferred-session',
        })
      );
      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'preferred-session',
          provider: 'gemini',
        })
      );
      expect(result._meta?.sessionId).toBe('preferred-session');

      scheduleSpy.mockRestore();
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('passes proof images while disabling tools for completion-proof reviewer sessions', async () => {
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      (invokeSession as jest.Mock).mockImplementationOnce(async () => {
        emitGlobalSessionEvent('proof-verifier-session', 'test-agent', {
          type: 'session_finalized',
          finalMessage: '{"verdict":"pass","reason":"Clear proof","missingEvidence":[]}',
        });
        return true;
      });

      const result = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Verify the attached proof.',
          create_session_id: 'proof-verifier-session',
          agent_id: 'test-agent',
          completion_mode: 'response',
          image_attachment: {
            path: '/tmp/proof.png',
            mime_type: 'image/png',
          },
        } as any,
        {
          agentId: 'root-agent',
          metadata: { completionProofVerifier: true },
        }
      );

      expect(result.isError).toBe(false);
      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'proof-verifier-session',
          imageAttachment: {
            path: '/tmp/proof.png',
            mimeType: 'image/png',
          },
          disableTools: true,
        })
      );
    });

    it('passes explicit workspace scope into delegated chat task creation', async () => {
      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Debug the mobile app login flow on the connected iPhone',
          create_session_id: 'aglit-mobile-qa-session',
          agent_id: 'test-agent',
          workspace_id: '5c380cb04542b8c3a1d56ae108cd7c7d',
          await_response: false,
        } as any,
        { agentId: 'root-agent', sessionId: 'root-session-without-workspace' }
      );

      expect(result.isError).toBe(false);
      expect(mockTaskService.ensureTaskForChatSession).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'aglit-mobile-qa-session',
          agentId: 'test-agent',
          workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
        })
      );
      expect(result._meta?.task).toEqual(
        expect.objectContaining({
          workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
        })
      );

      scheduleSpy.mockRestore();
    });

    it('dispatches a new chat even when task metadata linking remains pending', async () => {
      mockTaskService.ensureTaskForChatSession.mockImplementationOnce(
        () => new Promise(() => undefined)
      );
      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Run the delegated task now',
          create_session_id: 'metadata-pending-dispatch-session',
          agent_id: 'test-agent',
          completion_mode: 'queued',
          focus: false,
        } as any,
        { agentId: 'root-agent', sessionId: 'task-wrapper-session' }
      );

      expect(result.isError).toBe(false);
      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'metadata-pending-dispatch-session',
        })
      );
      expect(result._meta?.sessionId).toBe('metadata-pending-dispatch-session');
      scheduleSpy.mockRestore();
    });

    it('falls back to the target agent workspace for new delegated chat tasks', async () => {
      mockAgentService.getAgent.mockResolvedValue({
        ...mockAgentConfig,
        managedSource: {
          type: 'workspace',
          workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
        },
      } as AgentConfig);
      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Figure out why the connected iPhone is not visible',
          create_session_id: 'aglit-managed-agent-session',
          agent_id: 'test-agent',
          await_response: false,
        } as any,
        { agentId: 'root-agent', sessionId: 'root-session-without-workspace' }
      );

      expect(result.isError).toBe(false);
      expect(mockTaskService.ensureTaskForChatSession).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'aglit-managed-agent-session',
          agentId: 'test-agent',
          workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
        })
      );
      expect(result._meta?.task).toEqual(
        expect.objectContaining({
          workspaceId: '5c380cb04542b8c3a1d56ae108cd7c7d',
        })
      );

      scheduleSpy.mockRestore();
    });

    it('should constrain the session tool snapshot when tool_ids are provided', async () => {
      mockAgentService.getAgent.mockResolvedValue({
        ...mockAgentConfig,
        toolIds: ['p1_browser', 'p1_desktop', 'custom_web_google_sheets'],
      });

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('meridian-task-session')) {
          return false;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });

      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Run the Meridian regression task',
          create_session_id: 'meridian-task-session',
          agent_id: 'test-agent',
          tool_ids: ['p1_desktop', 'custom_web_google_sheets'],
          await_response: false,
        } as any,
        { agentId: 'root-agent', sessionId: 'context-seeded-session' }
      );

      expect(result.isError).toBe(false);
      expect(mockSessionManager.initializeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'meridian-task-session',
          tools: ['p1_desktop', 'custom_web_google_sheets'],
        })
      );
      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'meridian-task-session',
          agentConfig: expect.objectContaining({
            toolIds: ['p1_desktop', 'custom_web_google_sheets'],
          }),
        })
      );

      scheduleSpy.mockRestore();
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('should invoke provider using existing session_id', async () => {
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      const { loadConversationHistory } = await import('./chat-history-service');

      const loadHistoryMock = loadConversationHistory as jest.Mock;
      const previousLoadHistoryImpl = loadHistoryMock.getMockImplementation();
      loadHistoryMock.mockReturnValue([{ role: 'assistant', content: 'Follow-up response.' }]);

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('followup-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('followup-session')
      );

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Follow up message',
          session_id: 'followup-session',
          agent_id: 'test-agent',
        } as any,
        { agentId: 'root-agent' }
      );

      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'followup-session',
          provider: 'gemini',
          suppressUserMessageLog: true,
          recordUserMessage: false,
        })
      );
      expect(result.isError).toBe(false);

      loadHistoryMock.mockImplementation(previousLoadHistoryImpl ?? (() => []));
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('routes a follow-up into the active provider instead of starting a second invocation', async () => {
      const chatOrchestratorModule = await import('../../../../chat/chat-orchestrator-service');
      const invokeSession = chatOrchestratorModule.invokeSession as jest.Mock;
      (chatOrchestratorModule.hasProviderInvocationOwnerForSession as jest.Mock).mockReturnValue(
        true
      );

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('active-followup-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('active-followup-session')
      );
      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Use this updated direction.',
          session_id: 'active-followup-session',
          agent_id: 'test-agent',
          client_message_id: 'active-followup-message-1',
          await_response: false,
        } as any,
        { agentId: 'root-agent' }
      );

      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'active-followup-session',
        'Use this updated direction.',
        {
          source: 'send_message_follow_up',
          idempotencyKey: 'active-followup-message-1',
        }
      );
      expect(scheduleSpy).not.toHaveBeenCalled();
      expect(invokeSession).not.toHaveBeenCalled();
      expect(result.isError).toBe(false);
      expect(result._meta).toEqual(
        expect.objectContaining({
          sessionId: 'active-followup-session',
          queued: true,
        })
      );

      scheduleSpy.mockRestore();
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('resumes the native Codex thread without replaying synthetic conversation history', async () => {
      mockAgentService.getAgent.mockResolvedValue({
        ...mockAgentConfig,
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5' },
      });
      mockResolveCodexNativeSessionId.mockReturnValue('11111111-2222-3333-4444-555555555555');

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('codex-followup-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('codex-followup-session')
      );
      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Continue the actual task.',
          session_id: 'codex-followup-session',
          agent_id: 'test-agent',
          await_response: false,
        } as any,
        { agentId: 'root-agent' }
      );

      expect(mockResolveCodexNativeSessionId).toHaveBeenCalledWith(
        expect.stringContaining('codex-followup-session')
      );
      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'codex-followup-session',
          provider: 'codex',
          prompt: 'Continue the actual task.',
          codexResumeSessionId: '11111111-2222-3333-4444-555555555555',
        })
      );
      expect(result.isError).toBe(false);

      scheduleSpy.mockRestore();
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('uses only the native follow-up message for non-Codex providers', async () => {
      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('gemini-native-followup-session')) return true;
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('gemini-native-followup-session')
      );
      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Continue without replaying history.',
          session_id: 'gemini-native-followup-session',
          agent_id: 'test-agent',
          await_response: false,
        } as any,
        { agentId: 'root-agent' }
      );

      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'gemini',
          prompt: 'Continue without replaying history.',
        })
      );
      expect(result.isError).toBe(false);

      scheduleSpy.mockRestore();
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('should not replace resolved agent tools with stale session-config toolIds on follow-up', async () => {
      const { loadConversationHistory } = await import('./chat-history-service');
      const loadHistoryMock = loadConversationHistory as jest.Mock;
      const previousLoadHistoryImpl = loadHistoryMock.getMockImplementation();
      loadHistoryMock.mockReturnValue([]);
      mockAgentService.getAgent.mockResolvedValue({
        ...mockAgentConfig,
        toolIds: ['custom_web_google_sheets', 'p1_passwords'],
      });

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('stale-followup-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('stale-followup-session')
      );

      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Follow up with current inherited tools',
          session_id: 'stale-followup-session',
          agent_id: 'test-agent',
          await_response: false,
        } as any,
        { agentId: 'root-agent' }
      );

      expect(result.isError).toBe(false);
      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'stale-followup-session',
          agentConfig: expect.objectContaining({
            toolIds: expect.arrayContaining(['custom_web_google_sheets', 'p1_passwords']),
          }),
        })
      );

      scheduleSpy.mockRestore();
      loadHistoryMock.mockImplementation(previousLoadHistoryImpl ?? (() => []));
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('should post an email relay fallback when a delegated session returns assistant text without respond_to_user', async () => {
      const { loadConversationHistory } = await import('./chat-history-service');

      const loadHistoryMock = loadConversationHistory as jest.Mock;
      const previousLoadHistoryImpl = loadHistoryMock.getMockImplementation();
      loadHistoryMock.mockReturnValue([
        { role: 'assistant', content: 'Fallback email body from assistant text.' },
      ]);

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('followup-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('followup-session')
      );
      mockEmailRelayService.getSessionRelayTarget.mockReturnValue({
        threadId: 'thread-1',
        toEmail: 'allen@aglit.ai',
        replyMailboxEmail: 'lucas@aglit.ai',
        subject: 'Smoke test',
        references: [],
      });

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Follow up message',
          session_id: 'followup-session',
          agent_id: 'test-agent',
        } as any,
        { agentId: 'root-agent' }
      );

      expect(result.isError).toBe(false);
      expect(mockEmailRelayService.postSessionMessage).toHaveBeenCalledWith(
        'followup-session',
        'Fallback email body from assistant text.',
        expect.objectContaining({
          agentName: 'Test Agent',
        })
      );

      loadHistoryMock.mockImplementation(previousLoadHistoryImpl ?? (() => []));
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('should post an email relay fallback when provider finalizes with assistant text', async () => {
      mockEmailRelayService.getSessionRelayTarget.mockReturnValue({
        threadId: 'thread-1',
        toEmail: 'allen@aglit.ai',
        replyMailboxEmail: 'lucas@aglit.ai',
        subject: 'Smoke test',
        references: [],
      });
      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('followup-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('followup-session')
      );
      const { loadConversationHistory } = await import('./chat-history-service');
      const loadHistoryMock = loadConversationHistory as jest.Mock;
      const previousLoadHistoryImpl = loadHistoryMock.getMockImplementation();
      loadHistoryMock.mockReturnValue([]);

      const resultPromise = chatTool.execute(
        {
          action: 'send_message',
          message: 'Follow up message',
          session_id: 'followup-session',
          agent_id: 'test-agent',
        } as any,
        { agentId: 'root-agent' }
      );

      setTimeout(() => {
        emitGlobalSessionEvent('followup-session', 'test-agent', {
          type: 'session_finalized',
          finalMessage: 'Fallback email body from assistant text.',
          finalMessageSource: 'provider_final_answer',
        });
      }, 10);

      const result: CallToolResult = await resultPromise;

      expect(result.isError).toBe(false);
      expect(result.content?.[0]?.type).toBe('text');
      expect(result.content?.[0]?.text).toContain('Fallback email body from assistant text.');
      expect(mockEmailRelayService.postSessionMessage).toHaveBeenCalledWith(
        'followup-session',
        'Fallback email body from assistant text.',
        expect.objectContaining({
          agentName: 'Test Agent',
        })
      );

      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
      loadHistoryMock.mockImplementation(previousLoadHistoryImpl ?? (() => []));
    });

    it('does not load or format persisted history for native provider follow-ups', async () => {
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      const { loadConversationHistory, formatConversationHistory } =
        await import('./chat-history-service');

      const loadHistoryMock = loadConversationHistory as jest.Mock;
      const previousLoadHistoryImpl = loadHistoryMock.getMockImplementation();
      const formatHistoryMock = formatConversationHistory as jest.Mock;
      const previousFormatHistoryImpl = formatHistoryMock.getMockImplementation();
      loadHistoryMock
        .mockImplementationOnce(() => [
          {
            role: 'tool',
            content: 'PENDING_EXECUTION',
            metadata: { isExecuting: true },
            toolName: 'p1_chat',
          },
          {
            role: 'assistant',
            content: 'Previous answer.',
          },
        ])
        .mockImplementation(() => [{ role: 'assistant', content: 'Follow-up response.' }]);
      formatHistoryMock.mockClear();

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('followup-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('followup-session')
      );

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Follow up message',
          session_id: 'followup-session',
          agent_id: 'test-agent',
        } as any,
        { agentId: 'root-agent' }
      );

      const invocation = (invokeSession as jest.Mock).mock.calls[0]?.[0] as
        | { query?: string }
        | undefined;
      const query = invocation?.query ?? '';
      expect(query).toBe('Follow up message');
      expect(result.isError).toBe(false);

      loadHistoryMock.mockImplementation(previousLoadHistoryImpl ?? (() => []));
      formatHistoryMock.mockImplementation(previousFormatHistoryImpl ?? (() => ''));
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('should queue follow-up in background when await_response is false', async () => {
      const { clearClarificationFlag, clearFinalizedFlag, invokeSession } =
        await import('../../../../chat/chat-orchestrator-service');
      const { loadConversationHistory } = await import('./chat-history-service');

      const loadHistoryMock = loadConversationHistory as jest.Mock;
      const previousLoadHistoryImpl = loadHistoryMock.getMockImplementation();
      loadHistoryMock.mockReturnValue([{ role: 'assistant', content: 'Prior answer.' }]);

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('followup-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('followup-session')
      );

      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Background follow up',
          session_id: 'followup-session',
          agent_id: 'test-agent',
          await_response: false,
        } as any,
        { agentId: 'root-agent' }
      );

      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'followup-session',
          provider: 'gemini',
        })
      );
      expect(invokeSession).not.toHaveBeenCalled();
      expect(clearFinalizedFlag).toHaveBeenCalledWith('followup-session');
      expect(clearClarificationFlag).toHaveBeenCalledWith('followup-session');
      expect(result.isError).toBe(false);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('Follow-up queued for session followup-session'),
      });

      scheduleSpy.mockRestore();
      loadHistoryMock.mockImplementation(previousLoadHistoryImpl ?? (() => []));
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('should queue follow-up in background when completion_mode is queued', async () => {
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      const { loadConversationHistory } = await import('./chat-history-service');

      const loadHistoryMock = loadConversationHistory as jest.Mock;
      const previousLoadHistoryImpl = loadHistoryMock.getMockImplementation();
      loadHistoryMock.mockReturnValue([{ role: 'assistant', content: 'Prior answer.' }]);

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('followup-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('followup-session')
      );

      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Background follow up',
          session_id: 'followup-session',
          agent_id: 'test-agent',
          completion_mode: 'queued',
        } as any,
        { agentId: 'root-agent' }
      );

      expect(scheduleSpy).toHaveBeenCalled();
      expect(invokeSession).not.toHaveBeenCalled();
      expect(result.isError).toBe(false);
      expect(result._meta?.completionMode).toBe('queued');

      scheduleSpy.mockRestore();
      loadHistoryMock.mockImplementation(previousLoadHistoryImpl ?? (() => []));
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('launches a follow-up after reopening its paused durable task run', async () => {
      const taskRunIdentity = {
        taskId: 'task-123',
        runId: 'run-123',
        ownerId: 'owner-123',
      };
      mockTaskSchedulerService.resumePausedTaskRunForSession.mockResolvedValueOnce(taskRunIdentity);

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('paused-followup-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('paused-followup-session')
      );

      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Continue the paused task.',
          session_id: 'paused-followup-session',
          agent_id: 'test-agent',
          completion_mode: 'queued',
        } as any,
        { agentId: 'root-agent' }
      );

      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'paused-followup-session',
          taskRunIdentity,
        })
      );
      expect(mockPendingUserMessageService.queue).not.toHaveBeenCalled();
      expect(result.isError).toBe(false);

      scheduleSpy.mockRestore();
      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });
  });

  describe('send_message await_final_message', () => {
    it('should wait for session_finalized and return final message', async () => {
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      jest.spyOn(chatTool as any, 'generateSessionId').mockReturnValue('test-session-123');
      (invokeSession as jest.Mock).mockImplementationOnce(async () => {
        emitGlobalSessionEvent('test-session-123', 'test-agent', {
          type: 'text_delta',
          text: 'Working...',
        });
        emitGlobalSessionEvent('test-session-123', 'test-agent', {
          type: 'session_finalized',
          finalMessage: 'All set.',
        });
        return true;
      });
      const resultPromise = chatTool.execute(
        {
          action: 'send_message',
          message: 'Hello',
          agent_id: 'test-agent',
          await_final_message: true,
        } as any,
        { agentId: 'root-agent' }
      );

      const result: CallToolResult = await resultPromise;

      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'test-session-123',
          provider: 'gemini',
          suppressUserMessageLog: true,
          recordUserMessage: false,
        })
      );
      expect(result.isError).toBe(false);
      expect(result.content).toEqual([{ type: 'text', text: 'All set.' }]);
      expect(result._meta?.awaitFinalMessage).toBe(true);
      expect(result._meta?.finalMessage).toBe('All set.');
      expect(Array.isArray(result._meta?.awaitFinalMessagePartials)).toBe(true);
    });

    it('should post an email relay fallback for await_final_message assistant text', async () => {
      jest.spyOn(chatTool as any, 'generateSessionId').mockReturnValue('email-final-session');
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      const relayTarget = {
        threadId: 'thread-1',
        toEmail: 'allen@aglit.ai',
        replyMailboxEmail: 'merdy@aglit.ai',
        subject: 'Email final smoke',
        references: [],
      };
      mockEmailRelayService.getSessionRelayTarget
        .mockReturnValueOnce(null)
        .mockReturnValue(relayTarget);
      (invokeSession as jest.Mock).mockImplementationOnce(async () => {
        emitGlobalSessionEvent('email-final-session', 'test-agent', {
          type: 'session_finalized',
          finalMessage: 'Fallback email body from await_final_message.',
          finalMessageSource: 'assistant_message',
        });
        return true;
      });

      const resultPromise = chatTool.execute(
        {
          action: 'send_message',
          message: 'Hello',
          agent_id: 'test-agent',
          await_final_message: true,
        } as any,
        { agentId: 'root-agent' }
      );

      const result: CallToolResult = await resultPromise;

      expect(result.isError).toBe(false);
      expect(result.content).toEqual([
        { type: 'text', text: 'Fallback email body from await_final_message.' },
      ]);
      expect(result._meta?.emailRelayFallbackSent).toBe(true);
      expect(mockEmailRelayService.postSessionMessage).toHaveBeenCalledWith(
        'email-final-session',
        'Fallback email body from await_final_message.',
        expect.objectContaining({
          agentName: 'Test Agent',
        })
      );
    });

    it('should transfer email relay target from task context to created child chat', async () => {
      const relayTarget = {
        threadId: 'thread-task-email',
        toEmail: 'allen@aglit.ai',
        replyMailboxEmail: 'handy@aglit.ai',
        subject: 'Task email',
        references: [],
      };
      mockEmailRelayService.getSessionRelayTarget.mockImplementation((sessionId: unknown) =>
        sessionId === 'task-email-session' ? relayTarget : null
      );
      jest.spyOn(chatTool as any, 'generateSessionId').mockReturnValue('email-child-session');
      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Handle this email task',
          agent_id: 'test-agent',
          await_response: false,
        } as any,
        { agentId: 'root-agent', sessionId: 'task-email-session' }
      );

      expect(result.isError).toBe(false);
      expect(result._meta?.sessionId).toBe('email-child-session');
      expect(mockEmailRelayService.transferSessionRelayTarget).toHaveBeenCalledWith(
        'task-email-session',
        'email-child-session'
      );

      scheduleSpy.mockRestore();
    });

    it('should not email synthetic await_final_message timeout text', async () => {
      mockEmailRelayService.getSessionRelayTarget.mockReturnValue({
        threadId: 'thread-1',
        toEmail: 'allen@aglit.ai',
        replyMailboxEmail: 'merdy@aglit.ai',
        subject: 'Email final smoke',
        references: [],
      });

      const sent = await (chatTool as any).maybePostEmailRelayFallback({
        sessionId: 'email-timeout-session',
        agentId: 'test-agent',
        responseText: 'Timed out waiting for final response.',
      });

      expect(sent).toBe(false);
      expect(mockEmailRelayService.postSessionMessage).not.toHaveBeenCalled();
    });

    it('should not email progress-only assistant text as a final fallback', async () => {
      mockEmailRelayService.getSessionRelayTarget.mockReturnValue({
        threadId: 'thread-1',
        toEmail: 'allen@aglit.ai',
        replyMailboxEmail: 'merdy@aglit.ai',
        subject: 'Email final smoke',
        references: [],
      });

      const sent = await (chatTool as any).maybePostEmailRelayFallback({
        sessionId: 'email-progress-session',
        agentId: 'test-agent',
        responseText:
          "Sure, I'll draw a checkerboard in Meridian and send back proof when it's done.",
        finalMessageSource: 'assistant_message',
      });

      expect(sent).toBe(false);
      expect(mockEmailRelayService.postSessionMessage).not.toHaveBeenCalled();
    });

    it('should not email raw HTTP status errors as a final fallback', async () => {
      mockEmailRelayService.getSessionRelayTarget.mockReturnValue({
        threadId: 'thread-1',
        toEmail: 'allen@aglit.ai',
        replyMailboxEmail: 'merdy@aglit.ai',
        subject: 'Email final smoke',
        references: [],
      });

      const sent = await (chatTool as any).maybePostEmailRelayFallback({
        sessionId: 'email-status-error-session',
        agentId: 'test-agent',
        responseText: 'Request failed with status code 530',
        finalMessageSource: 'assistant_message',
      });

      expect(sent).toBe(false);
      expect(mockEmailRelayService.postSessionMessage).not.toHaveBeenCalled();
    });

    it('marks email-bound finalized runs as errors when no final email response was delivered', async () => {
      mockEmailRelayService.getSessionRelayTarget.mockReturnValue({
        threadId: 'thread-1',
        toEmail: 'allen@aglit.ai',
        replyMailboxEmail: 'merdy@aglit.ai',
        subject: 'Email final smoke',
        references: [],
      });
      jest.spyOn(chatTool as any, 'generateSessionId').mockReturnValue('task-email-no-final');
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      (invokeSession as jest.Mock).mockImplementation(async () => {
        emitGlobalSessionEvent('task-email-no-final', 'test-agent', {
          type: 'session_finalized',
          finalMessage: "Sure, I'll create the site and send back proof when it's done.",
          finalMessageSource: 'provider_final_answer',
        });
        return true;
      });

      const resultPromise = chatTool.execute(
        {
          action: 'send_message',
          message: 'Handle inbound email',
          create_session_id: 'task-email-no-final',
          agent_id: 'test-agent',
          focus: false,
          await_final_message: true,
        } as any,
        { agentId: 'root-agent' }
      );

      const result: CallToolResult = await resultPromise;

      expect(result.isError).toBe(true);
      expect(result._meta?.emailRelayFinalResponseRequired).toBe(true);
      expect(result._meta?.emailRelayFinalResponseDelivered).toBe(false);
      expect(result._meta?.emailRelayFinalResponseMissing).toBe(true);
      expect(mockEmailRelayService.postSessionMessage).not.toHaveBeenCalled();
    });

    it('should resolve on session_stop and return terminal context without timeout', async () => {
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      jest.spyOn(chatTool as any, 'generateSessionId').mockReturnValue('test-session-stop');
      const terminalAssistantMessage =
        '⚠️ Gemini exited without returning a response. You may need to switch models or retry in a moment.';
      (invokeSession as jest.Mock).mockImplementationOnce(async () => {
        emitGlobalSessionEvent('test-session-stop', 'test-agent', {
          type: 'message_added',
          message: {
            role: 'assistant',
            content: terminalAssistantMessage,
          },
        });
        emitGlobalSessionEvent('test-session-stop', 'test-agent', {
          type: 'session_stop',
          success: false,
          reason: 'Exited with code: 1',
        });
        return true;
      });
      const resultPromise = chatTool.execute(
        {
          action: 'send_message',
          message: 'Hello',
          agent_id: 'test-agent',
          await_final_message: true,
        } as any,
        { agentId: 'root-agent' }
      );

      const result: CallToolResult = await resultPromise;

      expect(result.isError).toBe(false);
      expect(result.content[0]).toMatchObject({ type: 'text' });
      const terminalText = (result.content[0] as { text?: string }).text ?? '';
      expect([terminalAssistantMessage, 'Exited with code: 1', 'Follow-up response.']).toContain(
        terminalText
      );
      expect(result._meta?.awaitFinalMessage).toBe(true);
      expect(result._meta?.awaitFinalMessageTimedOut).toBe(false);
    });

    it('should wait briefly for an assistant message that arrives after session_stop', async () => {
      mockSessionTodoService.checkCanFinalize.mockResolvedValue({ canFinalize: true });
      jest.spyOn(chatTool as any, 'generateSessionId').mockReturnValue('test-session-stop-race');
      const resultPromise = chatTool.execute(
        {
          action: 'send_message',
          message: 'Hello',
          agent_id: 'test-agent',
          await_final_message: true,
        } as any,
        { agentId: 'root-agent' }
      );

      setTimeout(() => {
        emitGlobalSessionEvent('test-session-stop-race', 'test-agent', {
          type: 'session_stop',
          success: true,
        });
      }, 0);

      setTimeout(() => {
        emitGlobalSessionEvent('test-session-stop-race', 'test-agent', {
          type: 'message_added',
          message: {
            role: 'assistant',
            content: '4',
          },
        });
      }, 100);

      const result: CallToolResult = await resultPromise;

      expect(result.isError).toBe(false);
      expect(result.content).toEqual([{ type: 'text', text: '4' }]);
      expect(result._meta?.finalMessage).toBe('4');
      expect(result._meta?.awaitFinalMessageTimedOut).toBe(false);
    });

    it('should wait briefly for an assistant message that arrives after session_finalized without a finalMessage payload', async () => {
      jest.useFakeTimers();
      try {
        const { wasSessionFinalized } = await import('../../../../chat/chat-orchestrator-service');
        (wasSessionFinalized as jest.Mock).mockReturnValue(true);
        const finalizationPromise = (chatTool as any).awaitFinalizedMessage({
          sessionId: 'test-session-finalized-race',
          agentId: 'test-agent',
          timeoutMs: 5_000,
          start: async () => true,
        });

        setTimeout(() => {
          emitGlobalSessionEvent('test-session-finalized-race', 'test-agent', {
            type: 'session_finalized',
          });
        }, 0);

        setTimeout(() => {
          emitGlobalSessionEvent('test-session-finalized-race', 'test-agent', {
            type: 'message_added',
            message: {
              role: 'assistant',
              content: '4',
            },
          });
        }, 100);

        await jest.advanceTimersByTimeAsync(500);

        const result = await finalizationPromise;

        expect(result.finalMessage).toBe('4');
        expect(result.lastAssistantMessage).toBe('4');
        expect(result.timedOut).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    it('does not let a historical assistant timeline entry satisfy a new dispatch', async () => {
      jest.useFakeTimers();
      const { readRecentSessionTimelineEntries } =
        await import('../../../../chat/session-timeline-log');
      const readRecentMock = readRecentSessionTimelineEntries as jest.Mock;
      mockHasSessionTimelineEntries.mockReturnValue(true);
      readRecentMock.mockReturnValue([
        {
          role: 'assistant',
          content: 'Historical checkpoint from the cancelled run.',
          timestamp: '2026-07-22T09:00:00.000Z',
          sequence: 41,
        },
      ]);

      try {
        const finalizationPromise = (chatTool as any).awaitFinalizedMessage({
          sessionId: 'task-historical-checkpoint',
          agentId: 'test-agent',
          sessionPath: path.join(TEST_SESSIONS_PATH, 'task-historical-checkpoint'),
          timeoutMs: 500,
          start: jest.fn().mockResolvedValue(true),
        });

        await jest.advanceTimersByTimeAsync(500);
        const result = await finalizationPromise;

        expect(result.finalMessage).toBeUndefined();
        expect(result.lastAssistantMessage).toBeUndefined();
        expect(result.timedOut).toBe(true);
        expect(result.dispatchTimelineBaseline.sequence).toBe(41);
      } finally {
        readRecentMock.mockReturnValue([]);
        mockHasSessionTimelineEntries.mockReturnValue(false);
        jest.useRealTimers();
      }
    });

    it('accepts an assistant timeline entry written after the dispatch baseline', async () => {
      jest.useFakeTimers();
      const { readRecentSessionTimelineEntries } =
        await import('../../../../chat/session-timeline-log');
      const readRecentMock = readRecentSessionTimelineEntries as jest.Mock;
      mockHasSessionTimelineEntries.mockReturnValue(true);
      let latestEntry = {
        role: 'assistant',
        content: 'Historical checkpoint.',
        timestamp: '2026-07-22T09:00:00.000Z',
        sequence: 41,
      };
      readRecentMock.mockImplementation(() => [latestEntry]);

      try {
        const finalizationPromise = (chatTool as any).awaitFinalizedMessage({
          sessionId: 'post-dispatch-checkpoint',
          agentId: 'test-agent',
          sessionPath: path.join(TEST_SESSIONS_PATH, 'post-dispatch-checkpoint'),
          timeoutMs: 5_000,
          start: jest.fn().mockImplementation(async () => {
            latestEntry = {
              role: 'assistant',
              content: 'New provider response.',
              timestamp: new Date().toISOString(),
              sequence: 42,
            };
            return true;
          }),
        });

        await jest.advanceTimersByTimeAsync(300);
        const result = await finalizationPromise;

        expect(result.finalMessage).toBe('New provider response.');
        expect(result.lastAssistantMessage).toBe('New provider response.');
        expect(result.timedOut).toBe(false);
      } finally {
        readRecentMock.mockReset();
        readRecentMock.mockReturnValue([]);
        mockHasSessionTimelineEntries.mockReturnValue(false);
        jest.useRealTimers();
      }
    });

    it('does not reread unchanged timeline chunks while waiting and reacts to a manifest change', async () => {
      const { readRecentSessionTimelineEntries } =
        await import('../../../../chat/session-timeline-log');
      const readRecentMock = readRecentSessionTimelineEntries as jest.Mock;
      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const statMock = fsModule.promises.stat as jest.Mock;
      const previousStatImpl = statMock.getMockImplementation();
      let manifestMtimeMs = 1;
      let latestEntry = {
        role: 'assistant',
        content: 'Historical checkpoint.',
        timestamp: '2026-07-22T09:00:00.000Z',
        sequence: 41,
      };
      mockHasSessionTimelineEntries.mockReturnValue(true);
      readRecentMock.mockImplementation(() => [latestEntry]);
      statMock.mockImplementation(async (target: string) => {
        if (target.endsWith(path.join('timeline', 'manifest.json'))) {
          return {
            isDirectory: () => false,
            mtime: new Date(manifestMtimeMs),
            mtimeMs: manifestMtimeMs,
            size: 128,
          };
        }
        if (previousStatImpl) {
          return previousStatImpl(target);
        }
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      });

      try {
        const finalizationPromise = (chatTool as any).awaitFinalizedMessage({
          sessionId: 'manifest-aware-timeline-wait',
          agentId: 'test-agent',
          sessionPath: path.join(TEST_SESSIONS_PATH, 'manifest-aware-timeline-wait'),
          timeoutMs: 5_000,
          start: jest.fn().mockResolvedValue(true),
        });

        // Exercise the real process timer: the old 250 ms loop would have reopened the chunks
        // four times during this window. Only baseline capture and post-start recovery read now.
        await new Promise(resolve => setTimeout(resolve, 1_100));
        expect(readRecentMock).toHaveBeenCalledTimes(2);

        latestEntry = {
          role: 'assistant',
          content: 'New provider response after manifest update.',
          timestamp: new Date().toISOString(),
          sequence: 42,
        };
        manifestMtimeMs = 2;

        const result = await finalizationPromise;
        expect(readRecentMock).toHaveBeenCalledTimes(3);
        expect(result.finalMessage).toBe('New provider response after manifest update.');
        expect(result.timedOut).toBe(false);
      } finally {
        statMock.mockImplementation(
          previousStatImpl ??
            (async () => {
              throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
            })
        );
        readRecentMock.mockReset();
        readRecentMock.mockReturnValue([]);
        mockHasSessionTimelineEntries.mockReturnValue(false);
      }
    }, 10_000);

    it('keeps canonical respond_to_user finalization authoritative after dispatch', async () => {
      const finalizationPromise = (chatTool as any).awaitFinalizedMessage({
        sessionId: 'task-canonical-final-response',
        agentId: 'test-agent',
        timeoutMs: 5_000,
        start: jest.fn().mockImplementation(async () => {
          emitGlobalSessionEvent('task-canonical-final-response', 'test-agent', {
            type: 'session_finalized',
            finalMessage: 'Canonical completion with proof.',
            finalMessageSource: 'respond_to_user',
          });
          return true;
        }),
      });

      const result = await finalizationPromise;

      expect(result.finalMessage).toBe('Canonical completion with proof.');
      expect(result.finalMessageSource).toBe('respond_to_user');
      expect(result.timedOut).toBe(false);
    });

    it('resolves an audited conversational reply despite unfinished todos without task completion metadata', async () => {
      mockSessionTodoService.checkCanFinalize.mockResolvedValueOnce({ canFinalize: false });
      const result = await (chatTool as any).awaitFinalizedMessage({
        sessionId: 'task-conversational-response',
        agentId: 'test-agent',
        timeoutMs: 5_000,
        start: jest.fn().mockImplementation(async () => {
          emitGlobalSessionEvent('task-conversational-response', 'test-agent', {
            type: 'message_added',
            message: {
              role: 'assistant',
              content: 'Acceptance is still open.',
              metadata: { fromRespondToUserTool: true, responseIntent: 'reply' },
            },
          });
          return true;
        }),
      });
      expect(result).toMatchObject({
        finalMessage: 'Acceptance is still open.',
        finalMessageSource: 'respond_to_user',
        responseIntent: 'reply',
        timedOut: false,
      });
      expect(mockSessionTodoService.checkCanFinalize).not.toHaveBeenCalled();
    });

    it('should not resolve from a visible assistant status message when unresolved todos remain', async () => {
      jest.useFakeTimers();
      try {
        const sessionId = 'task-test-session-unresolved-todos';
        mockSessionTodoService.checkCanFinalize.mockResolvedValue({
          canFinalize: false,
          error: 'Cannot finalize: 1 todo(s) are not resolved.',
          unresolvedMessage: 'The following todos must be completed before finalizing.',
        });
        const sessionPath = path.join(TEST_SESSIONS_PATH, sessionId);
        fs.mkdirSync(sessionPath, { recursive: true });
        fs.writeFileSync(
          path.join(sessionPath, 'todo-list.json'),
          JSON.stringify({
            items: [
              {
                id: 'todo-1',
                content: 'Finish the workbook run',
                status: 'pending',
              },
            ],
          })
        );

        const finalizationPromise = (chatTool as any).awaitFinalizedMessage({
          sessionId,
          agentId: 'test-agent',
          sessionPath,
          timeoutMs: 500,
          start: async () => true,
        });

        setTimeout(() => {
          emitGlobalSessionEvent(sessionId, 'test-agent', {
            type: 'message_added',
            message: {
              role: 'assistant',
              content: 'I copied the workbook tabs and am continuing.',
            },
          });
        }, 0);

        setTimeout(() => {
          emitGlobalSessionEvent(sessionId, 'test-agent', {
            type: 'session_stop',
            success: false,
            reason: 'Exited with unresolved todos',
          });
        }, 10);

        await jest.advanceTimersByTimeAsync(1_500);

        const result = await finalizationPromise;

        expect(result.finalMessage).toBeUndefined();
        expect(result.timedOut).toBe(true);
        expect(result.unresolvedTodosPreventedFinalization).toBe(true);
        expect(result.unresolvedTodosResumeHint).toContain(
          'provider lifecycle owns same-session recovery'
        );
        expect(result.unresolvedTodosResumeHint).not.toContain('p1_chat queue_message');
      } finally {
        jest.useRealTimers();
      }
    });

    it('should defer timeout while pending tool approval is active', async () => {
      jest.useFakeTimers();
      try {
        const { getActiveProviderInvocations } =
          await import('../../../../chat/chat-orchestrator-service');
        const getActiveInvocationsMock = getActiveProviderInvocations as jest.Mock;
        const sessionId = 'pending-approval-session';
        getActiveInvocationsMock.mockImplementation(() => [
          { sessionId, status: 'active', hasPendingApproval: true },
        ]);

        let settled = false;
        const finalizationPromise = (chatTool as any)
          .awaitFinalizedMessage({
            sessionId,
            agentId: 'test-agent',
            timeoutMs: 100,
            start: async () => true,
          })
          .then((result: any) => {
            settled = true;
            return result;
          });

        await jest.advanceTimersByTimeAsync(100);
        await Promise.resolve();
        expect(settled).toBe(false);

        getActiveInvocationsMock.mockImplementation(() => [
          { sessionId, status: 'active', hasPendingApproval: false },
        ]);
        await jest.advanceTimersByTimeAsync(100);

        const result = await finalizationPromise;
        expect(result.timedOut).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it('aborts a provider request that is still waiting for stream startup at the task timeout', async () => {
      jest.useFakeTimers();
      try {
        let startupAborted = false;
        const finalizationPromise = (chatTool as any).awaitFinalizedMessage({
          sessionId: 'task-stalled-provider-start',
          agentId: 'test-agent',
          timeoutMs: 100,
          start: (signal: AbortSignal) =>
            new Promise<boolean>(resolve => {
              signal.addEventListener(
                'abort',
                () => {
                  startupAborted = true;
                  resolve(false);
                },
                { once: true }
              );
            }),
        });

        await jest.advanceTimersByTimeAsync(100);
        const result = await finalizationPromise;

        expect(startupAborted).toBe(true);
        expect(result.timedOut).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should treat a visible assistant message as final once the provider is no longer active', async () => {
      jest.useFakeTimers();
      try {
        const { getActiveProviderInvocations } =
          await import('../../../../chat/chat-orchestrator-service');
        const getActiveInvocationsMock = getActiveProviderInvocations as jest.Mock;
        getActiveInvocationsMock.mockImplementation(() => []);

        const finalizationPromise = (chatTool as any).awaitFinalizedMessage({
          sessionId: 'test-session-direct-message',
          agentId: 'test-agent',
          timeoutMs: 5_000,
          start: async () => true,
        });

        emitGlobalSessionEvent('test-session-direct-message', 'test-agent', {
          type: 'message_added',
          message: {
            role: 'assistant',
            content: 'Canberra is the capital of Australia.',
          },
        });

        await jest.advanceTimersByTimeAsync(300);
        const result = await finalizationPromise;

        expect(result.finalMessage).toBe('Canberra is the capital of Australia.');
        expect(result.lastAssistantMessage).toBe('Canberra is the capital of Australia.');
        expect(result.timedOut).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should honor context timeout override for task sessions', () => {
      const timeout = (chatTool as any).getAwaitFinalMessageTimeoutMs('task-test-session', 240_000);
      expect(timeout).toBe(240_000);
    });

    it('should allow extended task timeout overrides above the default task ceiling', () => {
      const timeout = (chatTool as any).getAwaitFinalMessageTimeoutMs(
        'task-test-session',
        30 * 60 * 1000
      );
      expect(timeout).toBe(30 * 60 * 1000);
    });

    it('should use task timeout limits for delegated task context even with non-task session ids', () => {
      const timeout = (chatTool as any).getAwaitFinalMessageTimeoutMs(
        'agle-session',
        30 * 60 * 1000,
        false,
        { metadata: { taskId: 'task-agle' } }
      );
      expect(timeout).toBe(30 * 60 * 1000);
    });

    it('should clamp too-small context timeout overrides', () => {
      const timeout = (chatTool as any).getAwaitFinalMessageTimeoutMs('task-test-session', 5_000);
      expect(timeout).toBe(30_000);
    });

    it('should not set an await_final_message timeout for email relay sessions', () => {
      mockEmailRelayService.getSessionRelayTarget.mockReturnValue({
        threadId: 'thread-1',
        toEmail: 'allen@aglit.ai',
        replyMailboxEmail: 'handy@aglit.ai',
        subject: 'Long-running email task',
        references: [],
      });

      const timeout = (chatTool as any).getAwaitFinalMessageTimeoutMs(
        'email-relay-session',
        5_000,
        true
      );

      expect(timeout).toBeNull();
    });

    it('should treat completion_mode=finalized as await_final_message', async () => {
      mockEmailRelayService.getSessionRelayTarget.mockReturnValue(null);
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      jest
        .spyOn(chatTool as any, 'generateSessionId')
        .mockReturnValue('test-session-finalized-mode');
      (invokeSession as jest.Mock).mockImplementation(async () => {
        emitGlobalSessionEvent('test-session-finalized-mode', 'test-agent', {
          type: 'session_finalized',
          finalMessage: 'All set.',
        });
        return true;
      });

      const resultPromise = chatTool.execute(
        {
          action: 'send_message',
          message: 'Hello',
          agent_id: 'test-agent',
          completion_mode: 'finalized',
        } as any,
        { agentId: 'root-agent' }
      );

      const result: CallToolResult = await resultPromise;

      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'test-session-finalized-mode',
        })
      );
      expect(result.isError).toBe(false);
      expect(result.content).toEqual([{ type: 'text', text: 'All set.' }]);
      expect(result._meta?.completionMode).toBe('finalized');
      expect(result._meta?.awaitFinalMessage).toBe(true);
    });
  });

  describe('action routing', () => {
    it.each([
      ['parent task requester', 'Owner@aglit.ai', null, null, 'owner@aglit.ai'],
      ['parent session fallback', undefined, 'owner@aglit.ai', null, 'owner@aglit.ai'],
      ['explicit child requester', 'owner@aglit.ai', null, 'child@aglit.ai', 'child@aglit.ai'],
      ['unowned background task', undefined, null, null, null],
    ])(
      'preserves requester for an existing %s',
      async (_name, parentEmail, sessionEmail, childEmail, expected) => {
        mockTaskService.resolveTaskBySessionId.mockResolvedValueOnce({
          id: 'parent-task',
          workspaceId: 'workspace',
          requestedByEmail: parentEmail,
        });
        jest
          .spyOn(chatTool, 'readSessionRequestedByEmail')
          .mockImplementation((sessionPath: unknown) =>
            String(sessionPath).includes('child-session') ? childEmail : sessionEmail
          );
        const persist = jest
          .spyOn(chatTool, 'persistChatSessionTaskMetadata')
          .mockResolvedValue(undefined);
        await chatTool.ensureTaskForNewChatSession({
          sessionId: 'child-session',
          sessionPath: '/tmp/child-session',
          agentId: 'child-agent',
          context: { agentId: 'parent-agent', sessionId: 'parent-session' },
        });
        expect(mockTaskService.ensureTaskForChatSession).toHaveBeenCalledWith(
          expect.objectContaining({
            sessionId: 'child-session',
            parentTaskId: 'parent-task',
            requestedByEmail: expected,
          })
        );
        expect(persist).toHaveBeenCalledWith('/tmp/child-session', expect.anything(), expected);
      }
    );

    it('does not project an internal completion-proof reviewer chat into a task', async () => {
      const result = await chatTool.ensureTaskForNewChatSession({
        sessionId: 'proof-verifier-todo-todo-1',
        sessionPath: '/tmp/proof-verifier-todo-todo-1',
        agentId: 'completion-proof-verifier',
        context: {
          metadata: { completionProofVerifier: true },
        },
      });

      expect(result).toBeNull();
      expect(mockTaskService.ensureTaskForChatSession).not.toHaveBeenCalled();
    });

    it('should require action parameter', async () => {
      const result: CallToolResult = await chatTool.execute({ message: 'Test' } as any, {
        agentId: 'test-agent',
      });

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('action is required'),
      });
    });

    it('should require message for send_message action', async () => {
      const result: CallToolResult = await chatTool.execute({ action: 'send_message' } as any, {
        agentId: 'test-agent',
      });

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('message or audio_path is required'),
      });
    });

    it('should reject camelCase chat target aliases without dispatching or creating a chat', async () => {
      const sendMessageSpy = jest.spyOn(chatTool as any, 'sendMessage').mockResolvedValue({
        content: [{ type: 'text', text: 'queued' }],
        isError: false,
      });

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Continue the intended task',
          sessionId: 'intended-session',
          agentId: 'intended-agent',
        } as any,
        { agentId: 'caller-agent', sessionId: 'caller-session' }
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining("Unsupported p1_chat parameter 'sessionId'"),
      });
      expect(result.content[0]).toMatchObject({
        text: expect.stringContaining('No chat action was performed'),
      });
      expect(sendMessageSpy).not.toHaveBeenCalled();
    });

    it('should reject agentId even when session_id is canonical', async () => {
      const result: CallToolResult = await chatTool.execute({
        action: 'send_message',
        message: 'Continue a task',
        session_id: 'snake-session',
        agentId: 'camel-agent',
      } as any);

      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining("Unsupported p1_chat parameter 'agentId'"),
      });
    });

    it('should route generated chat history parameters unchanged', async () => {
      const result: CallToolResult = await chatTool.execute({
        action: 'get',
        session_id: 'snake-session',
        agent_id: 'snake-agent',
        include_messages: false,
      } as any);

      expect(result.isError).toBe(false);
      expect(mockChatHistoryTool.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          session_id: 'snake-session',
          agent_id: 'snake-agent',
          include_messages: false,
        }),
        undefined
      );
    });

    it('should route canonical snake_case set_agent_mode parameters', async () => {
      const setAgentModeSpy = jest.spyOn(chatTool as any, 'setAgentMode').mockResolvedValue({
        content: [{ type: 'text', text: 'Autopilot enabled.' }],
        isError: false,
      });

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'set_agent_mode',
          session_id: 'snake-session',
          agent_id: 'snake-agent',
          auto_approve_tools: true,
        },
        { agentId: 'root-agent' }
      );

      expect(result.isError).toBe(false);
      expect(setAgentModeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          session_id: 'snake-session',
          agent_id: 'snake-agent',
          auto_approve_tools: true,
        }),
        expect.objectContaining({ agentId: 'root-agent' })
      );
    });

    it('should default to root-agent when agent_id and context are missing', async () => {
      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute({
        action: 'send_message',
        message: 'Hello from default root agent',
        await_response: false,
      } as any);

      expect(result.isError).toBe(false);
      expect(mockAgentService.getAgent).toHaveBeenCalledWith('root-agent');
      expect(result._meta?.agentId).toBe('root-agent');

      scheduleSpy.mockRestore();
    });

    it('should not request focus by default for remote send_message executions', async () => {
      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'send_message',
          message: 'Hello from remote chat',
          await_response: false,
        } as any,
        {
          agentId: 'test-agent',
          isRemoteSession: true,
        } as ToolExecutionContext
      );

      expect(result.isError).toBe(false);
      expect(result._meta?.focusRequested).toBe(false);

      scheduleSpy.mockRestore();
    });

    it('should fall back to system default provider when agent has no chat provider', async () => {
      mockAgentService.getAgent.mockResolvedValueOnce({
        ...mockAgentConfig,
        id: 'root-agent',
        providerSettings: {},
      });
      mockSystemSettingsService.getSettings.mockResolvedValueOnce({
        providerSettings: {
          chatProvider: 'codex',
          chatModel: 'gpt-5',
        },
      });

      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute({
        action: 'send_message',
        message: 'Use system provider fallback',
        agent_id: 'root-agent',
        await_response: false,
      } as any);

      expect(result.isError).toBe(false);
      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'codex',
        })
      );

      scheduleSpy.mockRestore();
    });

    it('should default to aglit when no system provider is configured', async () => {
      mockAgentService.getAgent.mockResolvedValueOnce({
        ...mockAgentConfig,
        id: 'root-agent',
        providerSettings: {},
      });
      mockSystemSettingsService.getSettings.mockResolvedValueOnce({
        providerSettings: {},
      });

      const scheduleSpy = jest
        .spyOn(chatTool as any, 'scheduleBackgroundInvocation')
        .mockImplementation(() => undefined);

      const result: CallToolResult = await chatTool.execute({
        action: 'send_message',
        message: 'Use default aglit provider',
        agent_id: 'root-agent',
        await_response: false,
      } as any);

      expect(result.isError).toBe(false);
      expect(scheduleSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'aglit',
        })
      );

      scheduleSpy.mockRestore();
    });

    it('should delegate history actions to ChatHistoryTool', async () => {
      const result: CallToolResult = await chatTool.execute(
        { action: 'list', agent_id: 'test-agent' } as any,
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

  describe('await final response recovery', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('reports unresolved todos without launching a second recovery owner', async () => {
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const readFileSyncMock = fsModule.readFileSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      const previousReadFileSyncImpl = readFileSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation(
        (target: string) =>
          target.endsWith('todo-list.json') || target.endsWith('session-config.json')
      );
      readFileSyncMock.mockImplementation((target: string) => {
        if (target.endsWith('todo-list.json')) {
          return JSON.stringify({ items: [{ status: 'pending' }] });
        }
        if (target.endsWith('session-config.json')) {
          return JSON.stringify({
            providerSettings: { chatProvider: 'aglit', chatModel: 'gpt-5.6' },
          });
        }
        return previousReadFileSyncImpl ? previousReadFileSyncImpl(target) : '[]';
      });

      const resultPromise = (chatTool as any).awaitFinalizedMessage({
        sessionId: 'delegated-session-123',
        agentId: 'aglit-agle-agent',
        sessionPath: path.join(os.tmpdir(), 'delegated-session-123'),
        timeoutMs: 10,
        start: jest.fn().mockResolvedValue(true),
      });

      await jest.advanceTimersByTimeAsync(10);
      const result = await resultPromise;
      expect(result.timedOut).toBe(true);
      expect(result.unresolvedTodosPreventedFinalization).toBe(true);
      expect(result.unresolvedTodosResumeHint).toContain('provider lifecycle owns');
      expect(invokeSession).not.toHaveBeenCalled();

      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
      readFileSyncMock.mockImplementation(previousReadFileSyncImpl ?? (() => '[]'));
    });

    it('does not auto-resume unresolved todos after a manual stop', async () => {
      const { invokeSession, wasSessionUserCancelled } =
        await import('../../../../chat/chat-orchestrator-service');
      (wasSessionUserCancelled as jest.Mock).mockReturnValueOnce(true);

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const readFileSyncMock = fsModule.readFileSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      const previousReadFileSyncImpl = readFileSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => target.endsWith('todo-list.json'));
      readFileSyncMock.mockImplementation((target: string) => {
        if (target.endsWith('todo-list.json')) {
          return JSON.stringify({ items: [{ status: 'pending' }] });
        }
        return previousReadFileSyncImpl ? previousReadFileSyncImpl(target) : '[]';
      });

      const resultPromise = (chatTool as any).awaitFinalizedMessage({
        sessionId: 'manually-stopped-session-123',
        agentId: 'aglit-agle-agent',
        sessionPath: path.join(os.tmpdir(), 'manually-stopped-session-123'),
        timeoutMs: 10,
        start: jest.fn().mockResolvedValue(true),
      });

      await jest.advanceTimersByTimeAsync(10);
      const result = await resultPromise;

      expect(result.timedOut).toBe(true);
      expect(result.unresolvedTodosPreventedFinalization).toBe(true);
      expect(invokeSession).not.toHaveBeenCalled();

      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
      readFileSyncMock.mockImplementation(previousReadFileSyncImpl ?? (() => '[]'));
    });
  });

  describe('queue_message action', () => {
    it('rejects an assistant answer queued back into its own session before side effects', async () => {
      const result = await chatTool.execute(
        {
          action: 'queue_message',
          session_id: 'test-session-123',
          message: 'Here is my retrospective.',
        },
        { id: 'native-reply-tool', agentId: 'test-agent', sessionId: 'test-session-123' }
      );
      expect(result.isError).toBe(true);
      expect(result.content).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            text: expect.stringContaining('cannot deliver an assistant reply'),
          }),
        ])
      );
      expect(mockPendingUserMessageService.queue).not.toHaveBeenCalled();
      expect(mockLogUserMessage).not.toHaveBeenCalled();
    });
    beforeEach(() => {
      mockPendingUserMessageService.queue.mockClear();
      mockLogUserMessage.mockClear();
      jest
        .spyOn(chatTool as any, 'resolveExistingSession')
        .mockReturnValue({ agentId: 'test-agent', sessionPath: TEST_SESSION_PATH });
    });

    it.each(['completed', 'active'])(
      'keeps an employee report visible and wakes only pending acceptance (%s)',
      async status => {
        const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
        jest
          .spyOn(chatTool as any, 'resolveExistingSession')
          .mockReturnValue({ agentId: 'test-agent', sessionPath: TEST_SESSION_PATH });
        jest.spyOn(chatTool as any, 'isPassiveCoordinationMessage').mockReturnValue(true);
        jest.spyOn(chatTool as any, 'sessionExists').mockReturnValue(true);
        mockHasSessionTimelineEntries.mockReturnValue(true);
        mockTaskService.getTaskForExecution.mockResolvedValueOnce({
          id: 'employee-task',
          workspaceId: 'workspace',
          status,
          resolution: status === 'completed' ? 'completed' : undefined,
          delegatedExecution: {
            role: 'manager',
            taskId: 'employee-task',
            managerAgentId: 'test-agent',
            employeeAgentId: 'employee',
            originSessionId: 'test-session-123',
            sessionId: 'employee-chat',
          },
        });
        const result = await chatTool.execute(
          {
            action: 'queue_message',
            agent_id: 'test-agent',
            session_id: 'test-session-123',
            message: '14 mugs remaining.',
            resume_inactive_session: true,
          } as any,
          employeeReportContext(
            { agentId: 'employee', sessionId: 'employee-chat' },
            {
              wake: true,
              author: { kind: 'agent', id: 'employee', displayName: 'Employee' },
              report: {
                taskId: 'employee-task',
                workspaceId: 'workspace',
                sourceSessionId: 'employee-chat',
                status: 'completed',
              },
            }
          )
        );
        expect(result.isError).toBe(false);
        expect(mockLogUserMessage).toHaveBeenCalled();
        expect(mockPendingUserMessageService.queue).toHaveBeenCalled();
        expect(invokeSession).toHaveBeenCalledTimes(status === 'completed' ? 0 : 1);
      }
    );

    it('should queue a message successfully', async () => {
      const { clearClarificationFlag, clearFinalizedFlag } =
        await import('../../../../chat/chat-orchestrator-service');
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
        'Please do this next.',
        {
          displayMessage: 'Use the WIP base.',
          hiddenFromConversation: false,
          source: 'queued_user_message',
        }
      );
      expect(clearFinalizedFlag).toHaveBeenCalledWith('test-session-123');
      expect(clearClarificationFlag).toHaveBeenCalledWith('test-session-123');
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('queued'),
      });
    });

    it('treats a hidden composer transport as user input and releases a manual stop', async () => {
      const { clearUserCancelledFlag, wasSessionUserCancelled } =
        await import('../../../../chat/chat-orchestrator-service');
      const { readSessionConfig } = await import('../../../../chat/chat-history-service');
      (readSessionConfig as jest.Mock).mockReturnValueOnce({ agentId: 'test-agent' });
      (wasSessionUserCancelled as jest.Mock).mockReturnValueOnce(true);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          session_id: 'test-session-123',
          agent_id: 'test-agent',
          message: 'Use this before the next terminal call.',
          resume_inactive_session: true,
          __userInitiated: true,
        } as any,
        {
          agentId: 'test-agent',
          sessionId: 'test-session-123',
          hiddenFromConversation: true,
          metadata: { hiddenFromConversation: true },
        }
      );

      expect(result).toMatchObject({ isError: false });
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'test-session-123',
        'Use this before the next terminal call.',
        expect.objectContaining({
          hiddenFromConversation: false,
          source: 'queued_user_message',
        })
      );
      expect(clearUserCancelledFlag).toHaveBeenCalledWith('test-session-123');
    });

    it('delivers an authenticated STT transcript after internal argument flags are stripped', async () => {
      const result = await chatTool.execute(
        {
          action: 'queue_message',
          session_id: 'test-session-123',
          agent_id: 'test-agent',
          message: 'The purple lighthouse has seven windows.',
        },
        {
          id: 'native-voice-transcript',
          agentId: 'test-agent',
          sessionId: 'test-session-123',
          hiddenFromConversation: true,
          metadata: {
            userInitiated: true,
            hiddenFromConversation: true,
            remoteAuth: { userEmail: 'app-review@aglit.ai' },
          },
        }
      );

      expect(result.isError).toBe(false);
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'test-session-123',
        expect.stringContaining('The purple lighthouse has seven windows.'),
        expect.objectContaining({
          displayMessage: 'The purple lighthouse has seven windows.',
          hiddenFromConversation: false,
          source: 'queued_user_message',
        })
      );
      expect(mockLogUserMessage).toHaveBeenCalled();
    });

    it('waits for a terminal provider owner before resuming a composer follow-up', async () => {
      const {
        invokeSession,
        hasProviderInvocationOwnerForSession,
        isSessionProviderExplicitlyReleased,
      } = await import('../../../../chat/chat-orchestrator-service');
      const { readSessionConfig } = await import('../../../../chat/chat-history-service');
      (readSessionConfig as jest.Mock).mockReturnValue({
        agentId: 'test-agent',
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5.6-sol' },
      });
      jest.spyOn(chatTool as any, 'sessionExists').mockReturnValue(true);
      (hasProviderInvocationOwnerForSession as jest.Mock)
        .mockReturnValueOnce(true)
        .mockReturnValue(false);
      (isSessionProviderExplicitlyReleased as jest.Mock).mockReturnValue(false);
      mockIsSessionPersistentlyTerminal.mockReturnValue(true);

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          session_id: 'test-session-123',
          agent_id: 'test-agent',
          message: 'Continue after the final response.',
          resume_inactive_session: true,
          __userInitiated: true,
        } as any,
        {
          agentId: 'test-agent',
          sessionId: 'test-session-123',
          hiddenFromConversation: true,
          metadata: { hiddenFromConversation: true },
        }
      );

      expect(result).toMatchObject({
        isError: false,
        _meta: { resumedInactiveSession: true },
      });
      expect(hasProviderInvocationOwnerForSession).toHaveBeenCalledTimes(2);
      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'test-session-123',
          provider: 'codex',
          codexResumeSessionId: null,
          returnAfterStart: true,
        })
      );
      (readSessionConfig as jest.Mock).mockReturnValue(null);
    });

    it('delivers a follow-up to a live request_clarification waiter without resuming', async () => {
      const { invokeSession, hasProviderInvocationOwnerForSession } =
        await import('../../../../chat/chat-orchestrator-service');
      const { readSessionConfig } = await import('../../../../chat/chat-history-service');
      (readSessionConfig as jest.Mock).mockReturnValueOnce({ agentId: 'test-agent' });
      jest
        .spyOn(chatTool as any, 'resolveExistingSession')
        .mockReturnValue({ agentId: 'test-agent', sessionPath: TEST_SESSION_PATH });
      (hasProviderInvocationOwnerForSession as jest.Mock).mockReturnValue(true);
      mockAgentService.resolvePendingApprovalFromUserMessage.mockResolvedValue({
        handled: true,
        success: true,
        action: 'reply',
      });

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          agent_id: 'test-agent',
          session_id: 'test-session-123',
          message: 'Use the WIP base.',
          resume_inactive_session: true,
        } as any,
        {
          agentId: 'test-agent',
          sessionId: 'test-session-123',
          metadata: { userInitiated: true },
        }
      );

      expect(result.isError).toBe(false);
      expect(mockAgentService.resolvePendingApprovalFromUserMessage).toHaveBeenCalledWith({
        sessionId: 'test-session-123',
        message: 'Use the WIP base.',
        unknownIntentBehavior: 'reject',
        explicitIntentOnly: false,
      });
      expect(invokeSession).not.toHaveBeenCalled();
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'test-session-123',
        'Use the WIP base.',
        {
          displayMessage: 'Use the WIP base.',
          hiddenFromConversation: false,
          source: 'queued_user_message',
        }
      );
      expect(result.content[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('delivered to the waiting request_clarification'),
      });
      expect(result._meta).toMatchObject({
        deliveredToWaitingClarification: true,
        resumedInactiveSession: false,
      });
    });

    it('resumes a dead request_clarification session even when a zombie invocation still owns it', async () => {
      const { invokeSession, hasProviderInvocationOwnerForSession } =
        await import('../../../../chat/chat-orchestrator-service');
      (hasProviderInvocationOwnerForSession as jest.Mock).mockReturnValue(true);
      (invokeSession as jest.Mock).mockResolvedValueOnce(true);
      mockAgentService.resolvePendingApprovalFromUserMessage.mockResolvedValue({
        handled: false,
        success: true,
        action: 'reply',
      });

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('dead-clarify-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('dead-clarify-session')
      );

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          agent_id: 'test-agent',
          session_id: 'dead-clarify-session',
          message: 'hello?',
          resume_inactive_session: true,
        } as any,
        { agentId: 'root-agent', sessionId: 'dead-clarify-session' }
      );

      expect(result.isError).toBe(false);
      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'dead-clarify-session',
          query: 'hello?',
        })
      );
      expect(mockPendingUserMessageService.queue).not.toHaveBeenCalled();
      expect(result._meta).toMatchObject({
        deliveredToWaitingClarification: false,
        resumedInactiveSession: true,
      });

      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('rejects a pending approval when queueing a human follow-up', async () => {
      const { readSessionConfig } = await import('../../../../chat/chat-history-service');
      (readSessionConfig as jest.Mock).mockReturnValueOnce({ agentId: 'test-agent' });
      jest
        .spyOn(chatTool as any, 'resolveExistingSession')
        .mockReturnValue({ agentId: 'test-agent', sessionPath: TEST_SESSION_PATH });
      mockAgentService.resolvePendingApprovalFromUserMessage.mockResolvedValue({
        handled: true,
        success: true,
        action: 'reject',
      });

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          agent_id: 'test-agent',
          session_id: 'test-session-123',
          message: 'Continue the existing recovery. Restore the authorized credential session.',
        } as any,
        { agentId: 'test-agent', sessionId: 'test-session-123', metadata: { userInitiated: true } }
      );

      expect(result.isError).toBe(false);
      expect(mockAgentService.resolvePendingApprovalFromUserMessage).toHaveBeenCalledWith({
        sessionId: 'test-session-123',
        message: 'Continue the existing recovery. Restore the authorized credential session.',
        unknownIntentBehavior: 'reject',
        explicitIntentOnly: false,
      });
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'test-session-123',
        'Continue the existing recovery. Restore the authorized credential session.',
        {
          displayMessage:
            'Continue the existing recovery. Restore the authorized credential session.',
          hiddenFromConversation: false,
          source: 'queued_user_message',
        }
      );
    });

    it.each(['scheduled', 'manager'])(
      'preserves a pending approval when queueing a %s follow-up',
      async source => {
        jest.spyOn(chatTool as any, 'resolveExistingSession').mockReturnValue({
          agentId: 'test-agent',
          sessionPath: TEST_SESSION_PATH,
        });
        const context = {
          id: 'internal-follow-up',
          agentId: 'test-agent',
          sessionId: 'test-session-123',
        };
        const authoredContext =
          source === 'manager'
            ? withTaskContinuationAuthor(
                { ...context, metadata: { userInitiated: true } },
                { kind: 'agent', id: 'manager-agent', displayName: 'Mike', role: 'manager' }
              )
            : { ...context, sessionId: 'scheduler-session' };
        const message = 'Keep the current approval pending.\nThis is an internal progress update.';
        const result = await chatTool.execute(
          {
            action: 'queue_message',
            agent_id: 'test-agent',
            session_id: 'test-session-123',
            message,
            resume_inactive_session: false,
          } as any,
          authoredContext
        );
        expect(result.isError).toBe(false);
        expect(mockAgentService.resolvePendingApprovalFromUserMessage).not.toHaveBeenCalled();
        expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
          'test-session-123',
          expect.stringContaining(message),
          expect.objectContaining({ displayMessage: message })
        );
        if (source === 'manager') {
          expect(mockLogUserMessage).toHaveBeenCalledWith(
            'test-session-123',
            'test-agent',
            expect.objectContaining({
              content: message,
              metadata: expect.objectContaining({
                author: {
                  kind: 'agent',
                  id: 'manager-agent',
                  displayName: 'Mike',
                  role: 'manager',
                },
              }),
            })
          );
        }
      }
    );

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
        'Hello world',
        {
          hiddenFromConversation: false,
          source: 'queued_user_message',
        }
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
        'Context session message',
        {
          hiddenFromConversation: false,
          source: 'queued_user_message',
        }
      );
    });

    it('should prefer explicit agent_id over tool context for queue_message', async () => {
      const { updateSessionPrewarmState } = await import('../../../../chat/chat-history-service');

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          agent_id: 'handshake-agent',
          session_id: 'task-session-123',
          message: 'Use gmail.com',
        } as any,
        { agentId: 'root-agent', sessionId: 'task-session-123' }
      );

      expect(result.isError).toBe(false);
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'task-session-123',
        'Use gmail.com',
        {
          hiddenFromConversation: false,
          source: 'queued_user_message',
        }
      );
      expect(updateSessionPrewarmState).toHaveBeenCalledWith(
        expect.stringContaining(
          path.join('agents', 'handshake-agent', 'sessions', 'task-session-123')
        ),
        expect.any(Object)
      );
    });

    it('keeps retrying a completed-chat follow-up through a generation handoff', async () => {
      jest.spyOn(chatTool, 'sessionExists').mockReturnValue(true);
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      const { readSessionConfig } = await import('../../../../chat/chat-history-service');
      (readSessionConfig as jest.Mock).mockReturnValue({
        agentId: 'test-agent',
        providerSettings: { chatProvider: 'gemini', chatModel: 'gemini-2.0-flash' },
      });
      (invokeSession as jest.Mock)
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('task-session-123')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('task-session-123')
      );

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          agent_id: 'test-agent',
          session_id: 'task-session-123',
          message: 'Continue once.',
          client_message_id: 'completed-follow-up-1',
          resume_inactive_session: true,
        } as any,
        {
          agentId: 'test-agent',
          sessionId: 'task-session-123',
          metadata: { userInitiated: true },
        }
      );

      expect(result.isError).toBe(false);
      expect(invokeSession).toHaveBeenCalledTimes(4);
      expect(mockPendingUserMessageService.consumeAllEntries).not.toHaveBeenCalled();
      expect(mockPendingUserMessageService.restoreEntries).not.toHaveBeenCalled();
      expect(invokeSession).toHaveBeenLastCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'task-session-123',
          query: expect.stringContaining('pending follow-ups in arrival order'),
        })
      );
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'task-session-123',
        'Continue once.',
        expect.objectContaining({
          idempotencyKey: 'completed-follow-up-1',
          source: 'queued_user_message',
        })
      );
      expect(result._meta?.resumedInactiveSession).toBe(true);

      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('launches the provider after reopening a paused durable task run', async () => {
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      const taskRunIdentity = {
        taskId: 'task-123',
        runId: 'run-123',
        ownerId: 'owner-123',
      };
      mockTaskSchedulerService.resumePausedTaskRunForSession.mockResolvedValueOnce(taskRunIdentity);
      (invokeSession as jest.Mock).mockResolvedValueOnce(true);

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('paused-task-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('paused-task-session')
      );

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          agent_id: 'test-agent',
          session_id: 'paused-task-session',
          message: 'Continue the paused task.',
          resume_inactive_session: true,
        } as any,
        { agentId: 'root-agent', sessionId: 'paused-task-session' }
      );

      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'paused-task-session',
          query: expect.stringContaining('pending follow-ups in arrival order'),
          isRecoverySession: true,
          taskRunIdentity,
        })
      );
      expect(mockPendingUserMessageService.queue).not.toHaveBeenCalled();
      expect(result._meta?.resumedInactiveSession).toBe(true);

      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('keeps the message queued when inactive resume dispatch fails', async () => {
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      (invokeSession as jest.Mock).mockResolvedValue(false);

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('task-session-123')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('task-session-123')
      );

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          agent_id: 'test-agent',
          session_id: 'task-session-123',
          message: 'Continue the task.',
          resume_inactive_session: true,
        } as any,
        { agentId: 'root-agent', sessionId: 'task-session-123' }
      );

      expect(result.isError).toBe(false);
      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'test-agent',
          sessionId: 'task-session-123',
          query: expect.stringContaining('pending follow-ups in arrival order'),
        })
      );
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'task-session-123',
        'Continue the task.',
        {
          hiddenFromConversation: false,
          source: 'queued_user_message',
        }
      );
      expect(result._meta?.resumedInactiveSession).toBe(false);

      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('durably queues an interactive mini-chat follow-up when inactive resume dispatch fails', async () => {
      jest.spyOn(chatTool, 'sessionExists').mockReturnValue(true);
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      (invokeSession as jest.Mock).mockResolvedValue(false);
      const originalEntry = {
        message: 'Continue from the mini chat.',
        displayMessage: 'Continue from the mini chat.',
        hiddenFromConversation: false,
        source: 'queued_user_message',
        idempotencyKey: 'client-message-1',
        queuedAt: 123,
      };
      mockPendingUserMessageService.consumeAllEntries.mockReturnValueOnce([originalEntry]);

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('mini-chat-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('mini-chat-session')
      );

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          agent_id: 'test-agent',
          session_id: 'mini-chat-session',
          message: 'Continue from the mini chat.',
          client_message_id: 'client-message-1',
          resume_inactive_session: true,
        } as any,
        {
          agentId: 'test-agent',
          sessionId: 'mini-chat-session',
          metadata: { userInitiated: true },
        }
      );

      expect(result.isError).toBe(false);
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledTimes(1);
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'mini-chat-session',
        'Continue from the mini chat.',
        {
          displayMessage: 'Continue from the mini chat.',
          hiddenFromConversation: false,
          source: 'queued_user_message',
          idempotencyKey: 'client-message-1',
        }
      );
      expect(mockLogUserMessage).toHaveBeenCalledTimes(1);
      expect(result._meta?.resumedInactiveSession).toBe(false);

      // The accepting provider owns delivery and rollback, including failure after startup.
      // The composer must never mark a merely dispatched message delivered.
      expect(mockPendingUserMessageService.consumeAllEntries).not.toHaveBeenCalled();
      expect(mockPendingUserMessageService.restoreEntries).not.toHaveBeenCalled();

      expect(mockLogUserMessage).toHaveBeenCalledWith(
        'mini-chat-session',
        'test-agent',
        expect.objectContaining({
          metadata: expect.objectContaining({ clientMessageId: 'client-message-1' }),
        })
      );

      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('keeps provider recovery continuations hidden in pending delivery and timeline history', async () => {
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      (invokeSession as jest.Mock).mockResolvedValue(false);

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('recovered-task-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('recovered-task-session')
      );

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          agent_id: 'test-agent',
          session_id: 'recovered-task-session',
          message: 'Continue.',
          resume_inactive_session: true,
          hidden: true,
          focus: false,
        },
        {
          agentId: 'test-agent',
          sessionId: 'recovered-task-session',
          hiddenFromConversation: true,
          metadata: { recoveredProviderRestart: true },
        }
      );

      expect(result.isError).toBe(false);
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'recovered-task-session',
        'Continue.',
        expect.objectContaining({
          hiddenFromConversation: true,
          source: 'task_provider_recovery',
        })
      );
      expect(mockLogUserMessage).toHaveBeenCalledWith(
        'recovered-task-session',
        'test-agent',
        expect.objectContaining({
          content: 'Continue.',
          metadata: {
            source: 'task_provider_recovery',
            hiddenFromConversation: true,
          },
        })
      );
      expect(result._meta).toMatchObject({ hiddenFromConversation: true });

      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('resumes an existing inactive session without requiring the hidden resume flag', async () => {
      jest.spyOn(chatTool as any, 'resolveExistingSession').mockReturnValue({
        agentId: 'aglit-agle-agent',
        sessionPath: path.join(TEST_SESSIONS_PATH, 'chat-mrasc5yr-4cy8nbuy'),
      });
      jest.spyOn(chatTool, 'sessionExists').mockReturnValue(true);
      const { readSessionConfig } = await import('../../../../chat/chat-history-service');
      (readSessionConfig as jest.Mock).mockReturnValue({ agentId: 'aglit-agle-agent' });
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      (invokeSession as jest.Mock).mockResolvedValueOnce(true);

      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('aglit-agle-agent') && target.includes('chat-mrasc5yr')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation(
        (sessionPath: string) =>
          sessionPath.includes('aglit-agle-agent') && sessionPath.includes('chat-mrasc5yr')
      );

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          agent_id: 'aglit-agle-agent',
          session_id: 'chat-mrasc5yr-4cy8nbuy',
          message: 'Continue the existing QA task.',
        } as any,
        {
          agentId: 'root-agent',
          sessionId: 'chat-mrasc5yr-4cy8nbuy',
          metadata: { userInitiated: true },
        }
      );

      expect(result.isError).toBe(false);
      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'aglit-agle-agent',
          sessionId: 'chat-mrasc5yr-4cy8nbuy',
          query: expect.stringContaining('pending follow-ups in arrival order'),
          suppressUserMessageLog: true,
          recordUserMessage: false,
        })
      );
      expect(mockPendingUserMessageService.queue).not.toHaveBeenCalledWith(
        'chat-mrasc5yr-4cy8nbuy',
        'Continue the existing QA task.'
      );
      expect(result._meta?.resumedInactiveSession).toBe(true);

      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it('restarts an inactive Codex session from the persisted Aglit timeline', async () => {
      jest.spyOn(chatTool as any, 'resolveExistingSession').mockReturnValue({
        agentId: 'test-agent',
        sessionPath: path.join(TEST_SESSIONS_PATH, 'codex-queued-session'),
      });
      jest.spyOn(chatTool, 'sessionExists').mockReturnValue(true);
      const { readSessionConfig } = await import('../../../../chat/chat-history-service');
      (readSessionConfig as jest.Mock).mockReturnValue({
        agentId: 'test-agent',
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5' },
      });
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      (invokeSession as jest.Mock).mockResolvedValueOnce(true);
      mockAgentService.getAgent.mockResolvedValueOnce({
        ...mockAgentConfig,
        providerSettings: { chatProvider: 'codex', chatModel: 'gpt-5' },
      });
      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('codex-queued-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('codex-queued-session')
      );

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          agent_id: 'test-agent',
          session_id: 'codex-queued-session',
          message: 'Continue from the timeline.',
        } as any,
        {
          agentId: 'root-agent',
          sessionId: 'codex-queued-session',
          metadata: { userInitiated: true },
        }
      );

      expect(result).toMatchObject({ isError: false });
      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({
          query: expect.stringContaining('pending follow-ups in arrival order'),
          provider: 'codex',
          codexResumeSessionId: null,
        })
      );
      expect(result._meta?.resumedInactiveSession).toBe(true);

      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
    });

    it.each(['codex', 'grok'])(
      'queues reviewer feedback for a %s tool-only session without starting a worker',
      async provider => {
        const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
        (invokeSession as jest.Mock).mockResolvedValueOnce(true);
        mockAgentService.getAgent.mockResolvedValueOnce({
          ...mockAgentConfig,
          providerSettings: { chatProvider: provider, chatModel: 'gpt-5' },
        });
        const fsModule = jest.requireMock('fs') as typeof import('fs');
        const existsSyncMock = fsModule.existsSync as jest.Mock;
        const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
        existsSyncMock.mockImplementation((target: string) => {
          if (target.includes('codex-queued-session')) {
            return true;
          }
          return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
        });
        mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
          sessionPath.includes('codex-queued-session')
        );

        const result: CallToolResult = await chatTool.execute(
          {
            action: 'queue_message',
            agent_id: 'test-agent',
            session_id: 'codex-queued-session',
            message: 'Continue from the timeline.',
          } as any,
          {
            agentId: 'root-agent',
            sessionId: 'codex-queued-session',
            metadata: { completionProofFollowUp: true },
          }
        );

        expect(invokeSession).not.toHaveBeenCalled();
        expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
          'codex-queued-session',
          expect.any(String),
          expect.any(Object)
        );
        expect(result._meta?.resumedInactiveSession).toBe(false);

        existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
      }
    );

    it('resumes reviewer feedback in its existing native thread', async () => {
      const provider = 'codex';
      mockResolveCodexNativeSessionId.mockReturnValue('native-existing-thread');
      const { invokeSession } = await import('../../../../chat/chat-orchestrator-service');
      (invokeSession as jest.Mock).mockResolvedValueOnce(true);
      mockAgentService.getAgent.mockResolvedValueOnce({
        ...mockAgentConfig,
        providerSettings: { chatProvider: provider, chatModel: 'gpt-5' },
      });
      const fsModule = jest.requireMock('fs') as typeof import('fs');
      const existsSyncMock = fsModule.existsSync as jest.Mock;
      const previousExistsSyncImpl = existsSyncMock.getMockImplementation();
      existsSyncMock.mockImplementation((target: string) => {
        if (target.includes('codex-queued-session')) {
          return true;
        }
        return previousExistsSyncImpl ? previousExistsSyncImpl(target) : false;
      });
      mockHasSessionTimelineEntries.mockImplementation((sessionPath: string) =>
        sessionPath.includes('codex-queued-session')
      );

      const result: CallToolResult = await chatTool.execute(
        {
          action: 'queue_message',
          agent_id: 'test-agent',
          session_id: 'codex-queued-session',
          message: 'Continue from the timeline.',
        } as any,
        {
          agentId: 'root-agent',
          sessionId: 'codex-queued-session',
          metadata: { completionProofFollowUp: true },
        }
      );

      expect(invokeSession).toHaveBeenCalledWith(
        expect.objectContaining({ codexResumeSessionId: 'native-existing-thread' })
      );
      expect(mockPendingUserMessageService.queue).toHaveBeenCalledWith(
        'codex-queued-session',
        expect.any(String),
        expect.any(Object)
      );
      expect(result._meta?.resumedInactiveSession).toBe(true);

      existsSyncMock.mockImplementation(previousExistsSyncImpl ?? (() => false));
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
