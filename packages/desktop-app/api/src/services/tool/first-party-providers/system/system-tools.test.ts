/// <reference types="jest" />
import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import sharp from 'sharp';
import * as biometricApproval from './tools/biometric-approval';
import type { CallToolResult, ToolResultMeta } from '@aglit-ai/types';
import type { SystemToolsProvider as SystemToolsProviderType } from './system-tools';
import { PathManager } from '../../../../utils/path-manager';

if (!(globalThis as any).ReadableStream) {
  const streamWeb = require('node:stream/web') as { ReadableStream: typeof ReadableStream };
  (globalThis as any).ReadableStream = streamWeb.ReadableStream;
}
if (!(globalThis as any).MessagePort || !(globalThis as any).MessageChannel) {
  const workerThreads = require('node:worker_threads') as {
    MessagePort: typeof MessagePort;
    MessageChannel: typeof MessageChannel;
  };
  (globalThis as any).MessagePort = workerThreads.MessagePort;
  (globalThis as any).MessageChannel = workerThreads.MessageChannel;
}

const { SystemToolsProvider } = require('./system-tools') as {
  SystemToolsProvider: typeof SystemToolsProviderType;
};

describe('task checklist lifecycle wiring', () => {
  it.each([false, true])('reconciles after mark_done only when its audited result succeeds (error=%s)', async isError => {
    const provider = Object.create(SystemToolsProvider.prototype) as any;
    const result = { isError, content: [{ type: 'text', text: isError ? 'Proof rejected' : 'Todo completed' }] };
    provider.todoTool = { execute: jest.fn().mockResolvedValue(result) };
    provider.emitTodosUpdated = jest.fn().mockResolvedValue(undefined);
    provider.taskService = { reconcileChatSessionTaskTodos: jest.fn().mockResolvedValue(null) };
    const returned = await provider.executeTool('p1_todo', { action: 'mark_done', todoId: 'todo' }, {
      agentId: 'owning-agent', sessionId: 'owning-session',
    });
    expect(returned).toBe(result);
    if (isError) {
      expect(provider.taskService.reconcileChatSessionTaskTodos).not.toHaveBeenCalled();
    } else {
      expect(provider.taskService.reconcileChatSessionTaskTodos)
        .toHaveBeenCalledWith('owning-session', 'owning-agent');
      expect(provider.todoTool.execute.mock.invocationCallOrder[0])
        .toBeLessThan(provider.taskService.reconcileChatSessionTaskTodos.mock.invocationCallOrder[0]);
    }
  });
});

const { BaseRouter } = require('../../../../utils/base-router') as {
  BaseRouter: {
    handleApiRequest: (...args: any[]) => Promise<any>;
  };
};
const { container } = require('tsyringe') as { container: { resolve: <T>(token: any) => T } };
const { PendingUserMessageService } = require('../../../chat/pending-user-message-service') as {
  PendingUserMessageService: new (...args: any[]) => {
    queue: (sessionId: string, message: string) => void;
    consumeAll: (sessionId: string) => string[];
    hasWaiter: (sessionId: string) => boolean;
  };
};
const chatOrchestrator = require('../../../chat/chat-orchestrator-service') as {
  registerProviderInvocation: (
    streamId: string,
    entry: Record<string, unknown>,
    options?: { persist?: boolean }
  ) => void;
  getProviderInvocationEntry: (
    streamId: string
  ) => { status?: string; awaitingUserMessage?: boolean } | undefined;
  unregisterProviderInvocation: (streamId: string, options?: { persist?: boolean }) => void;
  releaseProviderInvocationsForSession: (
    sessionId: string,
    options?: { reason?: string }
  ) => Promise<{ success: boolean; errors: string[] }>;
  addSessionEventSubscriber: (
    sessionId: string,
    subscriber: (event: Record<string, unknown>) => void
  ) => boolean;
  removeSessionEventSubscriber: (
    sessionId: string,
    subscriber: (event: Record<string, unknown>) => void
  ) => boolean;
};
const { TaskEmailRelayService } = require('../../../task/task-email-relay-service') as {
  TaskEmailRelayService: new (...args: any[]) => unknown;
};
const { appendSessionTimelineEntry, readRecentSessionTimelineEntries } =
  require('../../../chat/session-timeline-log') as {
    appendSessionTimelineEntry: (sessionPath: string, entry: Record<string, unknown>) => void;
    readRecentSessionTimelineEntries: (
      sessionPath: string,
      options?: { limit?: number; newestFirst?: boolean }
    ) => Array<Record<string, any>>;
  };

type TestSystemToolsProvider = Omit<
  Pick<SystemToolsProviderType, 'executeTool' | 'setToolsProviderService'>,
  'executeTool'
> & {
  executeTool: (
    ...args: Parameters<SystemToolsProviderType['executeTool']>
  ) => Promise<CallToolResult>;
};

type TextToolContent = {
  type?: string;
  text?: unknown;
};

type ToolResultMetaWithPayload<TPayload> = ToolResultMeta & {
  result?: TPayload;
};

type ToolResultPayloadFixture = {
  action?: string;
  success?: boolean;
  total?: number;
  returned?: number;
  clips?: Array<{
    source?: string;
    transcript?: string;
    audioPath?: string;
    tags?: string[];
    midiPath?: string;
    musicAnalysis?: {
      status?: string;
    };
  }>;
  toolExecutionId?: string;
  toolName?: string;
  status?: 'pending' | 'completed' | 'failed';
  isExecuting?: boolean;
  nextStepHint?: string;
  isError?: boolean;
  orphanedExecution?: boolean;
  fallbackHint?: string;
  response?: {
    content?: Array<{ type?: string; text?: string }>;
    isError?: boolean;
    _meta?: {
      result?: {
        action?: string;
        terminalId?: string;
        calls?: ToolResultCallFixture[];
        results?: Array<{
          result?: {
            _meta?: {
              result?: {
                calls?: ToolResultCallFixture[];
              };
            };
          };
        }>;
      };
    };
  };
  responsePayload?: {
    results?: Array<{
      result?: {
        _meta?: {
          result?: {
            calls?: ToolResultCallFixture[];
          };
        };
      };
    }>;
  };
};

type SpeechClipsPayloadFixture = ToolResultPayloadFixture & {
  clips: NonNullable<ToolResultPayloadFixture['clips']>;
};

type ToolResultCallFixture = {
  displayName?: string;
  resolvedToolId?: string;
  appIcon?: string;
  actionLabel?: string;
  preview?: unknown;
  appId?: string;
  website?: string;
  requiresApproval?: boolean;
  arguments?: {
    x_aglit_ai_tool_reason?: string;
  };
};

const waitForCondition = async (
  predicate: () => boolean,
  options: { timeoutMs?: number; intervalMs?: number } = {}
): Promise<void> => {
  const timeoutMs = options.timeoutMs ?? 1000;
  const intervalMs = options.intervalMs ?? 20;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  expect(predicate()).toBe(true);
};

function firstTextContent(result: unknown): TextToolContent | undefined {
  const content = (result as { content?: unknown }).content as readonly unknown[] | undefined;
  const first = content?.[0];
  return first && typeof first === 'object' ? (first as TextToolContent) : undefined;
}

function toolText(result: unknown): string {
  const text = firstTextContent(result)?.text;
  return typeof text === 'string' ? text : String(text ?? '');
}

function parseToolJson<TPayload = ToolResultPayloadFixture>(result: unknown): TPayload {
  return JSON.parse(toolText(result)) as TPayload;
}

function toolMetaResult<TPayload>(result: unknown): TPayload | undefined {
  return (
    (result as { _meta?: ToolResultMeta })._meta as ToolResultMetaWithPayload<TPayload> | undefined
  )?.result;
}

function createProviderWithStubs(options?: {
  agentService?: Partial<{
    approvePendingTool: jest.Mock;
    rejectPendingTool: jest.Mock;
    getAgent: jest.Mock;
    toolRequiresApproval: jest.Mock;
    getToolOperation: jest.Mock;
    isNeverApprovalToolAction: jest.Mock;
    sendSessionCompletedPushNotification: jest.Mock;
    sendTodoCompletedPushNotification: jest.Mock;
    sendTaskClarificationRequiredPushNotification: jest.Mock;
    systemSettingsService: {
      getToolApprovalMode: jest.Mock;
    };
  }>;
  sessionTodoService?: Partial<{
    checkCanFinalize: jest.Mock;
    getSummary: jest.Mock;
    list: jest.Mock;
    reopenTodo: jest.Mock;
  }>;
  pausedToolService?: Partial<{
    registerUserInputRequest: jest.Mock;
    waitForApprovalResolution: jest.Mock;
    consumePendingApproval: jest.Mock;
    listPendingApprovalsForSession: jest.Mock;
    getPendingApprovalsForSession: jest.Mock;
  }>;
  desktopService?: Record<string, unknown>;
  taskService?: Record<string, unknown>;
  systemSettingsService?: Record<string, unknown>;
}): TestSystemToolsProvider {
  const noop = () => {};
  const pausedToolService = {
    registerUserInputRequest: jest.fn(),
    waitForApprovalResolution: jest.fn().mockResolvedValue({
      status: 'approved',
      entry: { message: 'Continue with the same session.' },
    }),
    consumePendingApproval: jest.fn(),
    listPendingApprovalsForSession: jest.fn().mockReturnValue([]),
    getPendingApprovalsForSession: jest.fn().mockReturnValue([]),
    ...(options?.pausedToolService ?? {}),
  };
  const agentService = {
    approvePendingTool: jest.fn().mockResolvedValue({ success: true }),
    rejectPendingTool: jest.fn().mockResolvedValue({ success: true }),
    getAgent: jest.fn().mockResolvedValue(null),
    toolRequiresApproval: jest.fn().mockReturnValue(false),
    getToolOperation: jest.fn().mockReturnValue(null),
    isNeverApprovalToolAction: jest.fn().mockReturnValue(false),
    sendSessionCompletedPushNotification: jest.fn().mockResolvedValue(undefined),
    sendTodoCompletedPushNotification: jest.fn().mockResolvedValue(undefined),
    sendTaskClarificationRequiredPushNotification: jest.fn().mockResolvedValue(undefined),
    systemSettingsService: {
      getToolApprovalMode: jest.fn().mockResolvedValue('all'),
    },
    ...(options?.agentService ?? {}),
  };
  const sessionTodoService = {
    checkCanFinalize: jest.fn().mockResolvedValue({ canFinalize: true }),
    getSummary: jest.fn().mockResolvedValue({ unresolvedItems: [] }),
    list: jest.fn().mockResolvedValue([]),
    reopenTodo: jest.fn().mockResolvedValue(undefined),
    ...(options?.sessionTodoService ?? {}),
  };
  const taskService = {
    syncChatSessionTaskMetadata: jest.fn().mockResolvedValue(null),
    applyChatSessionTaskLifecycleEvent: jest.fn().mockResolvedValue(null),
    resolveTaskBySessionId: jest.fn().mockResolvedValue(null),
    listTasks: jest.fn().mockResolvedValue([]),
    ...(options?.taskService ?? {}),
  };

  return new SystemToolsProvider(
    agentService as any, // AgentManagementService
    {} as any, // SessionManager
    {} as any, // ChatOrchestratorService
    {} as any, // RemoteMcpSessionService
    {} as any, // StreamStateRepository
    taskService as any, // TaskService
    {} as any, // TaskWebhookService
    {} as any, // ChatHistoryService
    {} as any, // ConversationSearchService
    sessionTodoService as any, // SessionTodoService
    {} as any, // RemoteAccessService
    {} as any, // ApiKeyService
    {} as any, // AgentSyncService
    {} as any, // LiveStreamControllerService
    {} as any, // CameraCaptureService
    {} as any, // RemoteCameraService
    (options?.desktopService ?? {}) as any, // DesktopService
    {} as any, // AudioRecordingService
    {} as any, // DesktopAppProfileService
    { stopAllStreamsForSession: noop } as any, // WindowRecordingService
    {} as any, // ComputerMetricsService
    pausedToolService as any, // PausedToolService
    (options?.systemSettingsService ?? {}) as any, // SystemSettingsService
    {} as any // AgentLearningService
  ) as TestSystemToolsProvider;
}

describe('SystemToolsProvider reply markup validation', () => {
  it.each([
    ['math', '\\frac{a}', 'x^2'],
    ['mermaid', 'sequenceDiagram\nAlice broken', 'sequenceDiagram\nAlice->>Bob: hello'],
  ])('rejects invalid %s before reply side effects and permits a corrected retry', async (kind, invalid, valid) => {
    const getAgent = jest.fn().mockResolvedValue(null);
    const provider = createProviderWithStubs({ agentService: { getAgent } });
    // Stop at the next existing guard so this boundary check cannot deliver a test reply.
    const attachments = jest.spyOn(provider as any, 'normalizeRespondToUserAttachments')
      .mockReturnValue({ error: 'Reached attachment validation' });
    const fence = (value: string) => '~~~' + kind + '\n' + value + '\n~~~';
    const rejected = await provider.executeTool('p1_system', {
      action: 'respond_to_user', finalMessage: fence(invalid),
    });
    expect(rejected.isError).toBe(true);
    expect(JSON.stringify(rejected.content)).toContain('Invalid ' + kind + ' markup');
    expect(attachments).not.toHaveBeenCalled();
    expect(getAgent).not.toHaveBeenCalled();

    const corrected = await provider.executeTool('p1_system', {
      action: 'respond_to_user', finalMessage: fence(valid),
    });
    expect(JSON.stringify(corrected.content)).toContain('Reached attachment validation');
    expect(attachments).toHaveBeenCalledTimes(1);
    expect(getAgent).not.toHaveBeenCalled();
  });
});

describe('SystemToolsProvider completion proof follow-up', () => {
  it('passes a scoped proof recording to task verification', async () => {
    const provider = createProviderWithStubs();
    const verify = jest.fn().mockResolvedValue({
      verdict: 'pass',
      reason: 'The recording shows the completed workflow.',
      missingEvidence: [],
    });
    (provider as any).completionProofVerifier.verify = verify;

    await (provider as any).verifyCompletedTask({
      task: { id: 'task-video', name: 'Verify reconnect workflow' },
      agentId: 'source-agent',
      sessionId: 'source-session',
      proofImageAssetUri: '/session-assets/source-agent/source-session/final.png',
      proofVideoAssetUri: '/session-assets/source-agent/source-session/reconnect.mp4',
    });

    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'task',
        itemId: 'task-video',
        proofImageAssetUri: '/session-assets/source-agent/source-session/final.png',
        proofVideoAssetUri: '/session-assets/source-agent/source-session/reconnect.mp4',
      })
    );
  });

  it('passes a todo primary video asset to verification instead of only its thumbnail', async () => {
    const sendTodoCompletedPushNotification = jest.fn().mockResolvedValue(undefined);
    const provider = createProviderWithStubs({
      agentService: { sendTodoCompletedPushNotification },
    });
    const verify = jest.fn().mockResolvedValue({
      verdict: 'pass',
      reason: 'The recording shows the completed workflow.',
      missingEvidence: [],
    });
    (provider as any).completionProofVerifier.verify = verify;

    const verdict = await (provider as any).verifyCompletedTodo({
      agentId: 'source-agent',
      sessionId: 'source-session',
      todoId: 'todo-video',
      todoContent: 'Verify reconnect workflow',
      completionSummary: 'The recording shows reconnect from start to finish.',
      proofAssetUri: '/session-assets/source-agent/source-session/reconnect.mp4',
      proofMimeType: 'video/mp4',
      proofThumbnailAssetUri: '/session-assets/source-agent/source-session/reconnect-thumb.png',
      imageUrl: '/session-assets/source-agent/source-session/reconnect-thumb.png',
    });

    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'todo',
        itemId: 'todo-video',
        proofImageAssetUri: '/session-assets/source-agent/source-session/reconnect-thumb.png',
        proofVideoAssetUri: '/session-assets/source-agent/source-session/reconnect.mp4',
      })
    );
    expect(verdict).toEqual(
      expect.objectContaining({
        verdict: 'pass',
        reason: 'The recording shows the completed workflow.',
      })
    );
    expect(sendTodoCompletedPushNotification).toHaveBeenCalledWith(
      'source-agent',
      expect.any(String),
      'source-session',
      'todo-video',
      'Verify reconnect workflow',
      'The recording shows reconnect from start to finish.',
      '/session-assets/source-agent/source-session/reconnect-thumb.png'
    );
  });

  it('reopens a failed todo and durably queues one visible follow-up to resume the same chat', async () => {
    const reopenTodo = jest.fn().mockResolvedValue(undefined);
    const list = jest.fn().mockResolvedValue([{ id: 'todo-1', status: 'pending' }]);
    const getSummary = jest.fn().mockResolvedValue({ pending: 1 });
    const sendTodoCompletedPushNotification = jest.fn().mockResolvedValue(undefined);
    const provider = createProviderWithStubs({
      agentService: { sendTodoCompletedPushNotification },
      sessionTodoService: { reopenTodo, list, getSummary },
    });
    const executeTool = jest.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'queued' }],
      isError: false,
    });
    (provider as any).toolsProviderService = { executeTool };
    (provider as any).completionProofVerifier.verify = jest.fn().mockResolvedValue({
      verdict: 'fail',
      reason: 'The screenshot does not show the final result.',
      missingEvidence: ['A fresh image of the completed UI.'],
    });
    const request = {
      agentId: 'source-agent',
      sessionId: 'source-session',
      todoId: 'todo-1',
      todoContent: 'Show the finished UI',
      completionSummary: 'The UI is finished.',
      imageUrl: '/session-assets/source-agent/source-session/proof.png',
    };

    await (provider as any).verifyCompletedTodo(request);
    await (provider as any).verifyCompletedTodo(request);

    expect(reopenTodo).toHaveBeenCalledWith(
      'source-agent',
      'source-session',
      'todo-1',
      expect.stringContaining('The screenshot does not show the final result.')
    );
    expect(sendTodoCompletedPushNotification).not.toHaveBeenCalled();
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(executeTool).toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'queue_message',
        agent_id: 'source-agent',
        session_id: 'source-session',
        focus: false,
        client_message_id: expect.stringMatching(/^completion-proof-follow-up-[a-f0-9]{64}$/),
        resume_inactive_session: true,
        message: expect.stringMatching(
          /The screenshot does not show the final result\.[\s\S]*Recapture:[\s\S]*A fresh image of the completed UI\./
        ),
      }),
      expect.objectContaining({
        agentId: 'source-agent',
        sessionId: 'source-session',
        metadata: expect.objectContaining({
          completionProofFollowUp: true,
          userInitiated: true,
        }),
      })
    );
  });

  it('does not reopen or nag when the verifier returns an invalid or error verdict', async () => {
    const reopenTodo = jest.fn().mockResolvedValue(undefined);
    const provider = createProviderWithStubs({
      sessionTodoService: { reopenTodo },
    });
    const executeTool = jest.fn();
    (provider as any).toolsProviderService = { executeTool };
    (provider as any).completionProofVerifier.verify = jest.fn().mockResolvedValue({
      verdict: 'error',
      reason: 'The proof verifier returned an invalid verdict.',
      missingEvidence: [],
    });

    const verdict = await (provider as any).verifyCompletedTodo({
      agentId: 'source-agent',
      sessionId: 'source-session',
      todoId: 'todo-error',
      todoContent: 'Verify playback',
      completionSummary: 'Playback is verified.',
      proofAssetUri: '/session-assets/source-agent/source-session/proof.mp4',
      proofMimeType: 'video/mp4',
    });

    expect(verdict.verdict).toBe('error');
    expect(reopenTodo).not.toHaveBeenCalled();
    expect(executeTool).not.toHaveBeenCalled();
  });
});

function attachRespondProof(
  _provider: TestSystemToolsProvider,
  agentId: string,
  sessionId: string
): { imageAssetUri: string } {
  const imageAssetUri = `/session-assets/${agentId}/${sessionId}/proofs/test-proof.png`;
  const proofPath = path.join(
    PathManager.getUserDataPath(),
    'agents',
    agentId,
    'sessions',
    sessionId,
    'proofs',
    'test-proof.png'
  );
  fs.mkdirSync(path.dirname(proofPath), { recursive: true });
  fs.writeFileSync(
    proofPath,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64'
    )
  );
  return { imageAssetUri };
}

describe('SystemToolsProvider voice helpers', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });
  it('rejects removed release_provider without resolving session work', async () => {
    const provider = createProviderWithStubs({
      sessionTodoService: {
        checkCanFinalize: jest.fn().mockResolvedValue({
          canFinalize: false,
          unresolvedItems: [{ id: 'todo-1', status: 'pending' }],
        }),
      },
    });

    const result = await provider.executeTool(
      'p1_system',
      { action: 'release_provider', reason: 'managed rollout handoff' },
      { id: 'release-exec', sessionId: 'release-session', agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(true);
    expect(toolText(result)).toContain('Unknown p1_system action: release_provider');
  });

  it('rejects deprecated collapse_live_stream action', async () => {
    const provider = createProviderWithStubs();

    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'collapse_live_stream',
        stream_id: 'stream-1',
      },
      {
        id: 'exec-collapse-1',
        sessionId: 'session-1',
        agentId: 'root-agent',
      } as any
    );

    expect(result.isError).toBe(true);
    expect(toolText(result)).toContain('Unknown p1_system action: collapse_live_stream');
  });

  it('returns a disabled error for p1_system action=execute_tools', async () => {
    const provider = createProviderWithStubs();
    const executeToolsSpy = jest
      .spyOn((provider as any).executeToolsTool, 'execute')
      .mockResolvedValue({ content: [{ type: 'text' as const, text: 'delegated' }] } as any);

    const args = {
      action: 'execute_tools',
      waitForResults: true,
      calls: [{ name: 'custom_web_chatgpt', arguments: { action: 'send_message' } }],
    };
    const context = { id: 'exec-tools-1', sessionId: 'session-1', agentId: 'root-agent' } as any;
    const result = await provider.executeTool('p1_system', args, context);

    expect(executeToolsSpy).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(toolText(result)).toContain('execute_tools is temporarily disabled');
  });

  it('does not dispatch execute_tools children while batching is disabled', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);
    const provider = createProviderWithStubs({
      agentService: {
        getAgent: jest.fn().mockResolvedValue({
          id: 'root-agent',
          toolIdToAgentSpecificToolContext: {},
        }),
        toolRequiresApproval: jest
          .fn()
          .mockImplementation(
            (_agentConfig: unknown, _tool: unknown, requestedToolName: string) => {
              return requestedToolName === 'p1_photos';
            }
          ),
        getToolOperation: jest.fn().mockImplementation((args?: Record<string, unknown>) => {
          return typeof args?.action === 'string' ? args.action : null;
        }),
        isNeverApprovalToolAction: jest.fn().mockReturnValue(false),
        systemSettingsService: {
          getToolApprovalMode: jest.fn().mockResolvedValue('read_only'),
        },
      },
    });

    provider.setToolsProviderService({
      findTool: jest.fn().mockImplementation(async (toolName: string) => ({
        id: toolName,
        name: toolName,
        displayName: toolName === 'p1_photos' ? 'Photos' : 'Memory',
        providerId: 'test-provider',
        providerName: 'Test Provider',
        providerType: 'test',
      })),
    } as any);

    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'execute_tools',
        calls: [
          { name: 'p1_memory', arguments: { action: 'search', query: 'vacation ideas' } },
          { name: 'p1_photos', arguments: { action: 'get_recent_photos' } },
        ],
      },
      { id: 'exec-tools-approval-1', sessionId: 'session-1', agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(true);
    expect(toolText(result)).toContain('execute_tools is temporarily disabled');
    expect(handleApiRequestSpy).not.toHaveBeenCalled();
  });

  it('routes p1_system action=list_tools through the list-tools dispatcher', async () => {
    const provider = createProviderWithStubs();
    const delegatedResult = {
      content: [{ type: 'text' as const, text: 'listed' }],
      isError: false,
    };
    const listToolsSpy = jest
      .spyOn((provider as any).listToolsTool, 'execute')
      .mockResolvedValue(delegatedResult as any);

    const args = {
      action: 'list_tools',
      provider: 'p1_system',
    };
    const context = { id: 'list-tools-1', sessionId: 'session-1', agentId: 'root-agent' } as any;
    const result = await provider.executeTool('p1_system', args, context);

    expect(listToolsSpy).toHaveBeenCalledWith(args, context);
    expect(result).toEqual(delegatedResult);
  });

  it('routes p1_system anywhere-access actions through the anywhere-access tool', async () => {
    const provider = createProviderWithStubs();
    const delegatedResult = {
      content: [{ type: 'text' as const, text: 'updated' }],
      isError: false,
    };
    const anywhereAccessSpy = jest
      .spyOn((provider as any).anywhereAccessTool, 'execute')
      .mockResolvedValue(delegatedResult as any);

    const args = {
      action: 'enable_anywhere_access',
    };
    const context = {
      id: 'enable-anywhere-access-1',
      sessionId: 'session-1',
      agentId: 'root-agent',
    } as any;
    const result = await provider.executeTool('p1_system', args, context);

    expect(anywhereAccessSpy).toHaveBeenCalledWith(args, context);
    expect(result).toEqual(delegatedResult);
  });

  it('returns a narrowed action schema for p1_system action=view_action_input_schema', async () => {
    const provider = createProviderWithStubs();
    provider.setToolsProviderService({
      getAllProviderTools: jest.fn().mockResolvedValue([
        {
          id: 'p1_file',
          name: 'p1_file',
          displayName: 'File',
          description: 'Unified file operations',
          inputSchema: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['view', 'search_paths'] },
              file_path: { type: 'string' },
              file_pattern: { type: 'string' },
              unrelated_flag: { type: 'boolean' },
            },
            required: ['action'],
            oneOf: [
              {
                type: 'object',
                properties: {
                  action: { type: 'string', const: 'view' },
                  file_path: { type: 'string' },
                },
                required: ['action', 'file_path'],
              },
              {
                type: 'object',
                properties: {
                  action: { type: 'string', const: 'search_paths' },
                  file_pattern: { type: 'string' },
                },
                required: ['action', 'file_pattern'],
              },
            ],
            discriminator: { propertyName: 'action' },
          },
          outputSchema: {
            oneOf: [
              {
                type: 'object',
                properties: { action: { type: 'string', const: 'search_paths' } },
              },
            ],
          },
        },
      ]),
    } as any);

    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'view_action_input_schema',
        tool_name: 'p1_file',
        tool_action: 'search_paths',
      },
      { id: 'schema-1', sessionId: 'session-1', agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    type ActionSchemaMeta = {
      action?: string;
      toolName?: string;
      toolAction?: string;
      availableActions?: string[];
      inputSchema?: {
        oneOf?: Array<{
          properties?: {
            action?: {
              const?: string;
            };
          };
        }>;
        properties?: unknown;
      };
    };
    const schemaMeta = toolMetaResult<ActionSchemaMeta>(result);

    expect(schemaMeta).toMatchObject({
      action: 'view_action_input_schema',
      toolName: 'p1_file',
      toolAction: 'search_paths',
    });
    expect(schemaMeta?.availableActions).toEqual(['view', 'search_paths']);
    expect(schemaMeta?.inputSchema?.oneOf).toBeUndefined();
    expect(schemaMeta?.inputSchema?.properties).toEqual(
      expect.objectContaining({
        action: expect.objectContaining({ const: 'search_paths' }),
        file_pattern: expect.objectContaining({ type: 'string' }),
        x_aglit_ai_tool_reason: expect.objectContaining({ type: 'string' }),
      })
    );
    expect(firstTextContent(result)?.type).toBe('text');
    expect(toolText(result)).not.toContain('unrelated_flag');
  });

  it('does not advertise flattened chat fields rejected by the action validator', async () => {
    const provider = createProviderWithStubs();
    provider.setToolsProviderService({
      getAllProviderTools: jest.fn().mockResolvedValue([
        {
          id: 'p1_chat',
          name: 'p1_chat',
          inputSchema: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['view', 'get'] },
              session_id: { type: 'string' },
              agent_id: { type: 'string' },
              include_messages: { type: 'boolean' },
              message_limit: { type: 'number' },
            },
            required: ['action'],
          },
        },
      ]),
    } as any);
    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'view_action_input_schema',
        tool_name: 'p1_chat',
        tool_action: 'view',
      },
      { id: 'schema-chat', sessionId: 'session-1', agentId: 'root-agent' } as any
    );
    const schema = toolMetaResult<any>(result).inputSchema;
    expect(schema.required).toEqual(expect.arrayContaining(['action', 'session_id']));
    expect(schema.properties.session_id).toBeDefined();
    expect(schema.properties.agent_id).toBeUndefined();
    expect(schema.properties.message_limit).toBeUndefined();
    expect(schema.properties.include_messages).toBeUndefined();
    expect(schema.additionalProperties).toBe(false);
  });

  it('accepts MCP-prefixed tool_name aliases in view_action_input_schema', async () => {
    const provider = createProviderWithStubs();
    (provider as any).toolsProviderService = {
      getAllProviderTools: jest.fn().mockResolvedValue([
        {
          id: 'custom_spotify',
          name: 'custom_spotify',
          displayName: 'Spotify',
          description: 'Spotify integration',
          inputSchema: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['list_liked_songs'] },
            },
            required: ['action'],
          },
          outputSchema: { type: 'object' },
        },
      ]),
    } as any;

    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'view_action_input_schema',
        tool_name: 'mcp__aglit-myra-personalization__custom_spotify',
        tool_action: 'list_liked_songs',
      },
      { id: 'schema-prefixed-1', sessionId: 'session-1', agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect(result._meta?.result).toMatchObject({
      action: 'view_action_input_schema',
      toolName: 'custom_spotify',
      toolAction: 'list_liked_songs',
    });
  });

  it('routes p1_system action=get_system_prompt through system-prompt handler', async () => {
    const provider = createProviderWithStubs();
    const delegatedResult = {
      content: [{ type: 'text' as const, text: 'prompt' }],
      isError: false,
    };
    const promptSpy = jest
      .spyOn(provider as any, 'getSystemPrompt')
      .mockResolvedValue(delegatedResult as any);

    const args = { action: 'get_system_prompt' };
    const context = {
      id: 'get-prompt-1',
      sessionId: 'session-1',
      agentId: 'root-agent',
    } as any;
    const result = await provider.executeTool('p1_system', args, context);

    expect(promptSpy).toHaveBeenCalledWith(args, context);
    expect(result).toEqual(delegatedResult);
  });

  it('returns speech transcripts within the requested window', async () => {
    const provider = createProviderWithStubs();
    const tmpPath = path.join(os.tmpdir(), `voice-ws-${Date.now()}.log`);
    const now = Date.now();
    const earlier = new Date(now - 5000).toISOString();
    const nowIso = new Date(now).toISOString();
    const log = [
      `[${earlier}] 🎤 [VoiceWS] Direct buffer result: {"text":"hello"}`,
      `[${nowIso}] 🎤 [VoiceWS] Direct buffer result: {"text":"approve all"}`,
    ].join('\n');
    fs.writeFileSync(tmpPath, log, 'utf-8');

    (provider as any).getVoiceLogPath = () => tmpPath;

    const result = await (provider as any).viewSpeech(
      { action: 'view_speech', windowSeconds: 10 },
      undefined
    );

    expect(result.isError).toBe(false);
    const entries = result._meta?.result?.entries as Array<{ text: string }>;
    expect(entries?.length).toBeGreaterThanOrEqual(1);
    expect(entries?.some(e => e.text.includes('approve all'))).toBe(true);
  });

  it('propagates cutoff hints through request_user_input when speech looked empty', async () => {
    const provider = createProviderWithStubs();
    const pausedToolService = (provider as any).toolApprovalService as {
      waitForApprovalResolution: jest.Mock;
      registerUserInputRequest: jest.Mock;
    };

    (provider as any).detectRecentSpeechCutoff = jest.fn(() => ({
      suspected: true,
      entries: ['2026-01-06T00:00:00Z Empty transcription after fallback'],
    }));

    pausedToolService.waitForApprovalResolution.mockResolvedValue({
      status: 'approved',
      entry: {
        manualActions: [{ id: 'done', label: 'Done' }],
        chosenActionId: 'done',
      },
    });

    const result = await (provider as any).handleRequestUserInput(
      { action: 'request_user_input', summary: 'Need confirmation', details: 'say ok' },
      { sessionId: 's1', agentId: 'a1' }
    );

    expect(pausedToolService.registerUserInputRequest).toHaveBeenCalled();
    expect(result.isError).toBe(false);
    expect(result._meta?.result?.cutoffSuspected).toBe(true);
    expect(result._meta?.result?.cutoffSnippets?.length).toBeGreaterThan(0);
  });

  it('lists paginated speech clips with transcript and audio path', async () => {
    const provider = createProviderWithStubs();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `voice-clips-${Date.now()}-`));
    const framesPath = path.join(tmpDir, 'frames.jsonl');
    const audioVoice = path.join(tmpDir, 'voice-a.wav');
    const audioWake = path.join(tmpDir, 'wake-a.wav');

    try {
      fs.writeFileSync(audioVoice, Buffer.from([0x00, 0x01]), 'binary');
      fs.writeFileSync(audioWake, Buffer.from([0x01, 0x02]), 'binary');

      const now = Date.now();
      const frames = [
        {
          timestamp: now - 3000,
          sessionId: 'session-a',
          transcript: 'hello from voice',
          audioPath: audioVoice,
          source: 'voice',
          audioDurationMs: 1200,
        },
        {
          timestamp: now - 1000,
          sessionId: 'session-a',
          transcript: 'wake up command',
          audioPath: audioWake,
          source: 'wake_word',
          audioDurationMs: 900,
        },
      ];
      fs.writeFileSync(framesPath, frames.map(frame => JSON.stringify(frame)).join('\n'), 'utf-8');

      (provider as any).getVoiceLearningFramesPath = () => framesPath;

      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'list_speech_clips',
          windowSeconds: 60,
          source: 'wake_word',
          limit: 1,
          offset: 0,
        },
        { id: 'exec-1', sessionId: 'current-session', agentId: 'root-agent' } as any
      );

      expect(result.isError).toBe(false);
      const payload = parseToolJson<SpeechClipsPayloadFixture>(result);
      expect(payload.action).toBe('list_speech_clips');
      expect(payload.success).toBe(true);
      expect(payload.total).toBe(1);
      expect(payload.returned).toBe(1);
      expect(payload.clips).toHaveLength(1);
      expect(payload.clips[0].source).toBe('wake_word');
      expect(payload.clips[0].transcript).toContain('wake up command');
      expect(payload.clips[0].audioPath).toBe(audioWake);
      expect(Array.isArray(payload.clips[0].tags)).toBe(true);
      expect(payload.clips[0].tags).toContain('wake_word');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('filters speech clips by query and derived tags', async () => {
    const provider = createProviderWithStubs();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `voice-clips-tags-${Date.now()}-`));
    const framesPath = path.join(tmpDir, 'frames.jsonl');
    const audioMusic = path.join(tmpDir, 'music.wav');
    const audioSpeech = path.join(tmpDir, 'speech.wav');

    try {
      fs.writeFileSync(audioMusic, Buffer.from([0x01, 0x02]), 'binary');
      fs.writeFileSync(audioSpeech, Buffer.from([0x03, 0x04]), 'binary');

      const now = Date.now();
      const frames = [
        {
          timestamp: now - 2000,
          sessionId: 'session-a',
          transcript: 'humming melody la la',
          audioPath: audioMusic,
          source: 'voice',
          audioDurationMs: 6000,
        },
        {
          timestamp: now - 1000,
          sessionId: 'session-a',
          transcript: 'open my calendar please',
          audioPath: audioSpeech,
          source: 'voice',
          audioDurationMs: 1800,
        },
      ];
      fs.writeFileSync(framesPath, frames.map(frame => JSON.stringify(frame)).join('\n'), 'utf-8');

      (provider as any).getVoiceLearningFramesPath = () => framesPath;

      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'list_speech_clips',
          windowSeconds: 60,
          query: 'melody',
          tagsAny: ['likely_music'],
        },
        { id: 'exec-2', sessionId: 'current-session', agentId: 'root-agent' } as any
      );

      expect(result.isError).toBe(false);
      const payload = parseToolJson<SpeechClipsPayloadFixture>(result);
      expect(payload.total).toBe(1);
      expect(payload.returned).toBe(1);
      expect(payload.clips[0].audioPath).toBe(audioMusic);
      expect(payload.clips[0].tags).toContain('likely_music');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns cached background basic-pitch metadata for clips', async () => {
    const provider = createProviderWithStubs();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `voice-clips-midi-${Date.now()}-`));
    const framesPath = path.join(tmpDir, 'frames.jsonl');
    const audioMusic = path.join(tmpDir, 'music.wav');
    const midiPath = path.join(tmpDir, 'music.mid');

    try {
      fs.writeFileSync(audioMusic, Buffer.from([0x01, 0x02]), 'binary');
      fs.writeFileSync(midiPath, Buffer.from([0x4d, 0x54, 0x68, 0x64]), 'binary');

      const now = Date.now();
      fs.writeFileSync(
        framesPath,
        JSON.stringify({
          timestamp: now - 1000,
          sessionId: 'session-midi',
          transcript: 'humming melody',
          audioPath: audioMusic,
          source: 'voice',
          audioDurationMs: 5000,
        }),
        'utf-8'
      );

      (provider as any).getVoiceLearningFramesPath = () => framesPath;
      (provider as any).getSpeechClipMusicAnalysis = jest.fn(() => ({
        status: 'ready',
        audioPath: audioMusic,
        updatedAt: new Date(now).toISOString(),
        midiPath,
        noteCount: 24,
        rawNoteCount: 24,
        elapsedMs: 18000,
      }));
      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'list_speech_clips',
          windowSeconds: 60,
          query: 'midi',
        },
        { id: 'exec-midi', sessionId: 'current-session', agentId: 'root-agent' } as any
      );

      expect(result.isError).toBe(false);
      const payload = parseToolJson<SpeechClipsPayloadFixture>(result);
      expect(payload.total).toBe(1);
      expect(payload.clips[0].midiPath).toBe(midiPath);
      expect(payload.clips[0].musicAnalysis?.status).toBe('ready');
      expect(payload.clips[0].tags).toContain('basic_pitch_ready');
      expect(payload.clips[0].tags).toContain('has_midi');
      expect(payload.clips[0].tags).toContain('music_notes_detected');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('prioritizes implicit MIDI tag search when query asks for transcription', async () => {
    const provider = createProviderWithStubs();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `voice-clips-midi-intent-${Date.now()}-`));
    const framesPath = path.join(tmpDir, 'frames.jsonl');
    const audioMidi = path.join(tmpDir, 'midi-source.wav');
    const audioSpeech = path.join(tmpDir, 'speech-source.wav');
    const midiPath = path.join(tmpDir, 'midi-source.mid');

    try {
      fs.writeFileSync(audioMidi, Buffer.from([0x01, 0x02]), 'binary');
      fs.writeFileSync(audioSpeech, Buffer.from([0x03, 0x04]), 'binary');
      fs.writeFileSync(midiPath, Buffer.from([0x4d, 0x54, 0x68, 0x64]), 'binary');

      const now = Date.now();
      const frames = [
        {
          timestamp: now - 2500,
          sessionId: 'session-midi',
          transcript: 'this audio should become a song',
          audioPath: audioMidi,
          source: 'voice',
          audioDurationMs: 7000,
        },
        {
          timestamp: now - 1000,
          sessionId: 'session-midi',
          transcript: 'this audio is my spoken request',
          audioPath: audioSpeech,
          source: 'voice',
          audioDurationMs: 1800,
        },
      ];
      fs.writeFileSync(framesPath, frames.map(frame => JSON.stringify(frame)).join('\n'), 'utf-8');

      (provider as any).getVoiceLearningFramesPath = () => framesPath;
      (provider as any).getSpeechClipMusicAnalysis = jest.fn((audioPath: string) => {
        if (audioPath === audioMidi) {
          return {
            status: 'ready',
            audioPath,
            updatedAt: new Date(now).toISOString(),
            midiPath,
            noteCount: 18,
            rawNoteCount: 18,
            elapsedMs: 12000,
          };
        }
        return undefined;
      });
      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'list_speech_clips',
          windowSeconds: 120,
          query: 'find midi transcription for this audio',
        },
        { id: 'exec-midi-intent', sessionId: 'current-session', agentId: 'root-agent' } as any
      );

      expect(result.isError).toBe(false);
      const payload = parseToolJson<SpeechClipsPayloadFixture>(result);
      expect(payload.returned).toBe(1);
      expect(payload.clips[0].audioPath).toBe(audioMidi);
      expect(payload.clips[0].tags).toContain('has_midi');
      expect(payload.clips[0].tags).toContain('basic_pitch_ready');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('views deferred tool results directly from tool-use records', async () => {
    const provider = createProviderWithStubs();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `tool-result-view-${Date.now()}-`));
    const agentId = 'root-agent';
    const sessionId = 'session-tool-result';
    const toolExecutionId = 'exec-123';
    const toolUseDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId, 'tool-use');
    const toolUseFilePath = path.join(toolUseDir, `2026-02-18T00-00-00Z_${toolExecutionId}.json`);

    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(path.join(tmpRoot, 'sessions', sessionId, 'tool-use'), { recursive: true });
      fs.mkdirSync(toolUseDir, { recursive: true });
      fs.writeFileSync(
        toolUseFilePath,
        JSON.stringify(
          {
            request: {
              toolName: 'custom_web_google_analytics',
              arguments: { action: 'ask', query: 'test query', tabId: '694816738' },
            },
            response: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    success: true,
                    data: { responseText: 'Analytics answer from assistant' },
                  }),
                },
              ],
              isError: false,
            },
            isError: false,
            metadata: { isExecuting: false },
          },
          null,
          2
        ),
        'utf-8'
      );

      const result = await provider.executeTool(
        'p1_system',
        { action: 'view_tool_result', toolExecutionId },
        { id: 'exec-view', sessionId, agentId } as any
      );

      expect(result.isError).toBe(false);
      const payload = parseToolJson(result);
      expect(payload.action).toBe('view_tool_result');
      expect(payload.status).toBe('completed');
      expect(payload.toolExecutionId).toBe(toolExecutionId);
      expect(payload.toolName).toBe('custom_web_google_analytics');
      expect(payload.response?.content?.[0]?.text).toContain('Analytics answer from assistant');
      expect(payload).not.toHaveProperty('fallbackHint');
      expect(payload).not.toHaveProperty('assistantMessage');
      expect(payload).not.toHaveProperty('responsePreview');
      expect(payload).not.toHaveProperty('responsePayload');
      expect(payload).not.toHaveProperty('toolUseFilePath');
      expect(toolMetaResult<ToolResultPayloadFixture>(result)).not.toHaveProperty('response');
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('includes an explicit wait hint when the tool is still executing', async () => {
    const provider = createProviderWithStubs();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `tool-result-running-${Date.now()}-`));
    const agentId = 'root-agent';
    const sessionId = 'session-tool-running';
    const toolExecutionId = 'exec-running';
    const toolUseDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId, 'tool-use');
    const toolUseFilePath = path.join(toolUseDir, `2026-02-18T00-00-00Z_${toolExecutionId}.json`);

    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(toolUseDir, { recursive: true });
      fs.writeFileSync(
        toolUseFilePath,
        JSON.stringify(
          {
            request: {
              toolName: 'custom_web_chatgpt',
              arguments: { action: 'edit_image' },
            },
            response: {
              content: [{ type: 'text', text: '{}' }],
              isError: false,
            },
            isError: false,
            metadata: { isExecuting: true },
          },
          null,
          2
        ),
        'utf-8'
      );

      const result = await provider.executeTool(
        'p1_system',
        { action: 'view_tool_result', toolExecutionId },
        { id: 'exec-view-running', sessionId, agentId } as any
      );

      expect(result.isError).toBe(false);
      const payload = parseToolJson(result);
      expect(payload.action).toBe('view_tool_result');
      expect(payload.status).toBe('pending');
      expect(payload.isExecuting).toBe(true);
      expect(payload.nextStepHint).toContain('p1_system action="wait"');
      expect(payload).not.toHaveProperty('fallbackHint');
      expect(payload).not.toHaveProperty('response');
      expect(payload).not.toHaveProperty('toolUseFilePath');
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('returns structured response payloads from tool _meta results when text is not JSON', async () => {
    const provider = createProviderWithStubs();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `tool-result-meta-${Date.now()}-`));
    const agentId = 'root-agent';
    const sessionId = 'session-tool-meta';
    const toolExecutionId = 'exec-meta';
    const toolUseDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId, 'tool-use');
    const toolUseFilePath = path.join(toolUseDir, `2026-02-18T00-00-00Z_${toolExecutionId}.json`);

    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(toolUseDir, { recursive: true });
      fs.writeFileSync(
        toolUseFilePath,
        JSON.stringify(
          {
            request: {
              toolName: 'p1_terminal',
              arguments: { action: 'open', command: 'pnpm --version' },
            },
            response: {
              content: [
                {
                  type: 'text',
                  text: 'Started codex code session in oneshot mode at /tmp/project. Terminal ID: terminal-123.',
                },
              ],
              isError: false,
              _meta: {
                result: {
                  action: 'launch',
                  success: true,
                  command: 'pnpm --version',
                  terminalId: 'terminal-123',
                },
              },
            },
            isError: false,
            metadata: { isExecuting: false },
          },
          null,
          2
        ),
        'utf-8'
      );

      const result = await provider.executeTool(
        'p1_system',
        { action: 'view_tool_result', toolExecutionId },
        { id: 'exec-view-meta', sessionId, agentId } as any
      );

      expect(result.isError).toBe(false);
      const payload = parseToolJson(result);
      expect(payload.action).toBe('view_tool_result');
      expect(payload.status).toBe('completed');
      expect(payload.toolName).toBe('p1_terminal');
      expect(payload.response?._meta?.result).toEqual(
        expect.objectContaining({
          action: 'launch',
          terminalId: 'terminal-123',
        })
      );
      expect(payload).not.toHaveProperty('responsePayload');
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('redacts execute_tools enrichment fields from model-visible response payloads only', async () => {
    const provider = createProviderWithStubs();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `tool-result-enrichment-${Date.now()}-`));
    const agentId = 'root-agent';
    const sessionId = 'session-tool-enrichment';
    const toolExecutionId = 'exec-enrichment';
    const toolUseDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId, 'tool-use');
    const toolUseFilePath = path.join(toolUseDir, `2026-02-18T00-00-00Z_${toolExecutionId}.json`);

    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(toolUseDir, { recursive: true });
      fs.writeFileSync(
        toolUseFilePath,
        JSON.stringify(
          {
            request: {
              toolName: 'p1_system',
              arguments: { action: 'execute_tools' },
            },
            response: {
              content: [
                { type: 'text', text: 'Executed 1 tools in parallel (1 succeeded, 0 failed)' },
              ],
              isError: false,
              _meta: {
                result: {
                  mode: 'await_results',
                  results: [
                    {
                      index: 0,
                      toolName: 'custom_web_suno',
                      result: {
                        _meta: {
                          result: {
                            calls: [
                              {
                                name: 'custom_web_suno',
                                displayName: 'Suno',
                                resolvedToolId: 'custom_web_suno',
                                appIcon: 'https://cdn.example.com/suno.png',
                                actionLabel: 'Create',
                                requiresApproval: true,
                                preview: { prompt: 'Myra' },
                                appId: 'suno',
                                website: 'https://suno.com',
                                arguments: {
                                  prompt: 'Myra',
                                  x_aglit_ai_tool_reason: 'Run Suno flow',
                                },
                              },
                            ],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
            isError: false,
            metadata: { isExecuting: false },
          },
          null,
          2
        ),
        'utf-8'
      );

      const result = await provider.executeTool(
        'p1_system',
        { action: 'view_tool_result', toolExecutionId },
        { id: 'exec-view-enrichment', sessionId, agentId } as any
      );

      expect(result.isError).toBe(false);
      const payload = parseToolJson(result);
      const modelCall =
        payload.response?._meta?.result?.results?.[0]?.result?._meta?.result?.calls?.[0] ?? null;
      expect(modelCall).not.toBeNull();
      if (!modelCall) {
        throw new Error('Expected model-visible tool call payload');
      }
      expect(modelCall.displayName).toBeUndefined();
      expect(modelCall.resolvedToolId).toBeUndefined();
      expect(modelCall.appIcon).toBeUndefined();
      expect(modelCall.actionLabel).toBeUndefined();
      expect(modelCall.preview).toBeUndefined();
      expect(modelCall.appId).toBeUndefined();
      expect(modelCall.website).toBeUndefined();
      expect(modelCall.requiresApproval).toBeUndefined();
      expect(modelCall.arguments?.x_aglit_ai_tool_reason).toBeUndefined();

      const auditPayload = toolMetaResult<ToolResultPayloadFixture>(result);
      expect(auditPayload).not.toHaveProperty('response');
      expect(auditPayload).not.toHaveProperty('responsePayload');
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('marks stale isExecuting records as orphaned failures with browser fallback guidance', async () => {
    const provider = createProviderWithStubs({
      agentService: {
        isToolExecutionActiveForSession: jest.fn().mockReturnValue(false) as any,
      } as any,
    });
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `tool-result-orphaned-${Date.now()}-`));
    const agentId = 'root-agent';
    const sessionId = 'session-tool-orphaned';
    const toolExecutionId = 'exec-orphaned';
    const toolUseDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId, 'tool-use');
    const toolUseFilePath = path.join(toolUseDir, `2026-02-18T00-00-00Z_${toolExecutionId}.json`);

    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(toolUseDir, { recursive: true });
      fs.writeFileSync(
        toolUseFilePath,
        JSON.stringify(
          {
            request: {
              toolName: 'custom_web_chatgpt',
              arguments: { action: 'edit_image', tabId: 'tab-123' },
            },
            response: {
              content: [{ type: 'text', text: '{}' }],
              isError: false,
            },
            isError: false,
            metadata: { isExecuting: true },
          },
          null,
          2
        ),
        'utf-8'
      );
      const staleDate = new Date(Date.now() - 5 * 60 * 1000);
      fs.utimesSync(toolUseFilePath, staleDate, staleDate);

      const result = await provider.executeTool(
        'p1_system',
        { action: 'view_tool_result', toolExecutionId },
        { id: 'exec-view-orphaned', sessionId, agentId } as any
      );

      expect(result.isError).toBe(false);
      const payload = parseToolJson(result);
      expect(payload.action).toBe('view_tool_result');
      expect(payload.isExecuting).toBe(false);
      expect(payload.isError).toBe(true);
      expect(payload.orphanedExecution).toBe(true);
      expect(payload.nextStepHint).toContain('Treat this execution as failed');
      expect(payload.fallbackHint).toContain('p1_browser');

      const updated = JSON.parse(fs.readFileSync(toolUseFilePath, 'utf-8'));
      expect(updated.metadata.isExecuting).toBe(false);
      expect(updated.metadata.orphanedExecution).toBe(true);
      expect(updated.isError).toBe(true);
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('keeps pending native approvals pending instead of completing or orphaning them', async () => {
    const provider = createProviderWithStubs({
      agentService: {
        isToolExecutionActiveForSession: jest.fn().mockReturnValue(false) as any,
      } as any,
    });
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `tool-result-approval-${Date.now()}-`));
    const agentId = 'root-agent';
    const sessionId = 'session-tool-approval';
    const toolExecutionId = 'exec-pending-approval';
    const toolUseDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId, 'tool-use');
    const toolUseFilePath = path.join(toolUseDir, `2026-08-28T00-00-00Z_${toolExecutionId}.json`);

    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(toolUseDir, { recursive: true });
      fs.writeFileSync(
        toolUseFilePath,
        JSON.stringify(
          {
            request: {
              toolName: 'p1_terminal',
              arguments: {
                action: 'type',
                x_aglit_ai_approval_request: 'Approve deploying the canary?',
              },
            },
            response: { status: 'pending_approval', approvalRequired: true },
            content: 'PENDING_APPROVAL',
            isError: false,
            metadata: { isExecuting: false, approvalStatus: 'pending' },
          },
          null,
          2
        ),
        'utf-8'
      );
      const staleDate = new Date(Date.now() - 5 * 60 * 1000);
      fs.utimesSync(toolUseFilePath, staleDate, staleDate);

      const result = await provider.executeTool(
        'p1_system',
        { action: 'view_tool_result', toolExecutionId },
        { id: 'exec-view-pending-approval', sessionId, agentId } as any
      );

      expect(result.isError).toBe(false);
      const payload = parseToolJson(result);
      expect(payload.status).toBe('pending');
      expect(payload.isExecuting).toBe(true);
      expect(payload.orphanedExecution).toBeUndefined();
      expect(payload.nextStepHint).toContain('still executing');

      const unchanged = JSON.parse(fs.readFileSync(toolUseFilePath, 'utf-8'));
      expect(unchanged.metadata.orphanedExecution).toBeUndefined();
      expect(unchanged.metadata.approvalStatus).toBe('pending');
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('SystemToolsProvider approval gating', () => {
  beforeEach(() => {
    jest.spyOn(chatOrchestrator, 'releaseProviderInvocationsForSession').mockResolvedValue({
      success: true,
      errors: [],
    } as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('allows an unticketed coordination reply with unfinished backlog without requesting user input', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `respond-to-user-${Date.now()}-`));
    const agentId = 'root-agent';
    const sessionId = 'session-awaiting-followup';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);

    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    const releaseProviderInvocations = jest
      .spyOn(chatOrchestrator, 'releaseProviderInvocationsForSession')
      .mockResolvedValue({ success: true, errors: [] });
    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString() }, null, 2),
        'utf-8'
      );

      const registerUserInputRequest = jest.fn();
      const waitForApprovalResolution = jest.fn();
      const provider = createProviderWithStubs({
        pausedToolService: { registerUserInputRequest, waitForApprovalResolution },
        sessionTodoService: {
          checkCanFinalize: jest.fn().mockResolvedValue({
            canFinalize: false,
            unresolvedMessage: '47 backlog todos remain',
          }),
        },
      });
      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          response_intent: 'complete_task',
          finalMessage: 'Need the target workflow before I can continue.',
          followUpSuggestions: ['Share the target website and workflow'],
          proof: attachRespondProof(provider, agentId, sessionId),
        },
        {
          id: 'exec-respond-1',
          sessionId,
          agentId,
        } as any
      );

      expect(result.isError).toBe(false);

      const sessionConfig = JSON.parse(
        fs.readFileSync(path.join(sessionDir, 'session-config.json'), 'utf-8')
      );
      expect(sessionConfig.respondedAt).toEqual(expect.any(String));
      expect(sessionConfig.awaitingUserMessage).toBe(false);
      expect(sessionConfig.hiddenUntilUserMessage).toBe(false);
      expect(sessionConfig.autoApproveTools).toBe(false);
      expect(sessionConfig.terminalReason).toBe('completed');
      expect(registerUserInputRequest).not.toHaveBeenCalled();
      expect(waitForApprovalResolution).not.toHaveBeenCalled();
      expect(releaseProviderInvocations).toHaveBeenCalledTimes(1);
      expect(releaseProviderInvocations).toHaveBeenCalledWith(sessionId, {
        reason: 'respond_to_user completed',
        disposition: 'completed',
      });
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('retries a failed provider release without duplicating the final reply', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `respond-release-retry-${Date.now()}-`));
    const agentId = 'root-agent';
    const sessionId = 'session-release-retry';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    const releaseProviderInvocations = jest
      .spyOn(chatOrchestrator, 'releaseProviderInvocationsForSession')
      .mockResolvedValueOnce({ success: false, errors: ['persist failed'] } as any)
      .mockResolvedValueOnce({ success: true, errors: [] } as any);
    const applyChatSessionTaskLifecycleEvent = jest.fn().mockResolvedValue(null);

    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString() }, null, 2),
        'utf-8'
      );
      const provider = createProviderWithStubs({
        taskService: { applyChatSessionTaskLifecycleEvent },
      });
      const input = {
        action: 'respond_to_user',
        response_intent: 'complete_task',
        finalMessage: 'The audited handoff is complete.',
        proof: attachRespondProof(provider, agentId, sessionId),
      };
      const context = { id: 'exec-release-retry', sessionId, agentId } as any;

      const failed = await provider.executeTool('p1_system', input, context);
      expect(failed.isError).toBe(true);
      expect(toolText(failed)).toContain('session remains open for recovery');
      expect(readRecentSessionTimelineEntries(sessionDir, { limit: 10 })).toHaveLength(0);
      expect(
        JSON.parse(fs.readFileSync(path.join(sessionDir, 'session-config.json'), 'utf-8'))
          .respondedAt
      ).toBeUndefined();
      expect(applyChatSessionTaskLifecycleEvent).not.toHaveBeenCalled();

      const succeeded = await provider.executeTool('p1_system', input, context);
      expect(succeeded.isError).toBe(false);
      expect(
        readRecentSessionTimelineEntries(sessionDir, { limit: 10 }).filter(
          entry => entry.role === 'assistant' && entry.content === input.finalMessage
        )
      ).toHaveLength(1);
      expect(releaseProviderInvocations).toHaveBeenCalledTimes(2);
      expect(applyChatSessionTaskLifecycleEvent).toHaveBeenCalledTimes(1);
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('allows respond_to_user when followUpSuggestions is omitted', async () => {
    const tmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), `respond-to-user-no-followup-${Date.now()}-`)
    );
    const agentId = 'root-agent';
    const sessionId = 'session-awaiting-no-followup';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);

    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString() }, null, 2),
        'utf-8'
      );

      const applyChatSessionTaskLifecycleEvent = jest.fn().mockResolvedValue(null);
      const provider = createProviderWithStubs({
        taskService: { applyChatSessionTaskLifecycleEvent },
      });
      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          response_intent: 'complete_task',
          finalMessage: 'Validation complete.',
          proof: attachRespondProof(provider, agentId, sessionId),
        },
        {
          id: 'exec-respond-no-followup',
          sessionId,
          agentId,
        } as any
      );

      expect(result.isError).toBe(false);

      const sessionConfig = JSON.parse(
        fs.readFileSync(path.join(sessionDir, 'session-config.json'), 'utf-8')
      );
      expect(sessionConfig.respondedAt).toEqual(expect.any(String));
      expect(sessionConfig.awaitingUserMessage).toBe(false);
      expect(sessionConfig.hiddenUntilUserMessage).toBe(false);
      expect(sessionConfig.autoApproveTools).toBe(false);
      expect(sessionConfig.terminalReason).toBe('completed');
      expect(applyChatSessionTaskLifecycleEvent).toHaveBeenCalledWith(
        sessionId,
        'respond_to_user',
        'Validation complete.'
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('allows an audited explicit completion claim while manager reconciliation remains responsible for children', async () => {
    const applyChatSessionTaskLifecycleEvent = jest.fn().mockResolvedValue(undefined);
    const provider = createProviderWithStubs({
      taskService: {
        resolveTaskBySessionId: jest
          .fn()
          .mockResolvedValue({ id: 'parent',  }),
        listTasks: jest.fn().mockResolvedValue([
          {
            id: 'child',
            parentTaskId: 'parent',
            name: 'Fix preview overlay',
            status: 'active',
            delegatedExecution: {
              role: 'manager',
              originSessionId: 'manager-chat',
              reportedStatus: 'progress',
            },
          },
        ]),
        applyChatSessionTaskLifecycleEvent,
      },
    });
    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'respond_to_user',
        response_intent: 'complete_task',
        finalMessage: 'The fix is queued and is not verified yet.',
      },
      { id: 'exec-manager-final', agentId: 'manager', sessionId: 'manager-chat' } as any
    );
    expect(result).toEqual(expect.objectContaining({ isError: false }));
    expect(applyChatSessionTaskLifecycleEvent).toHaveBeenCalled();
  });

  it('allows a simple reply without image proof when the session has no todos', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `respond-no-proof-${Date.now()}-`));
    const agentId = 'root-agent';
    const sessionId = 'session-simple-greeting';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString() }, null, 2),
        'utf-8'
      );
      const provider = createProviderWithStubs();

      const result = await provider.executeTool(
        'p1_system',
        { action: 'respond_to_user', finalMessage: 'Hi Allen — what can I help you with?' },
        { id: 'exec-simple-greeting', sessionId, agentId } as any
      );

      expect(result.isError).toBe(false);
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('allows a nonvisual final reply when the session contains tracked todos', async () => {
    const provider = createProviderWithStubs({
      sessionTodoService: {
        list: jest
          .fn()
          .mockResolvedValue([{ id: 'todo-1', content: 'Verify result', type: 'todo' }]),
      },
    });

    const result = await provider.executeTool(
      'p1_system',
      { action: 'respond_to_user', finalMessage: 'Done.' },
      {
        id: 'exec-todo-without-proof',
        sessionId: 'session-with-todo',
        agentId: 'root-agent',
      } as any
    );

    expect(result.isError).not.toBe(true);
  });

  it('still sends mobile push when focus suppresses only the local desktop notification', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `respond-push-focused-${Date.now()}-`));
    const agentId = 'agent-focused-push';
    const sessionId = 'session-focused-push';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    const sendSessionCompletedPushNotification = jest.fn().mockResolvedValue(undefined);
    const desktopNotificationSpy = jest
      .spyOn(chatOrchestrator as any, 'sendDesktopSessionCompletedNotification')
      .mockImplementation(() => undefined);
    jest.spyOn(chatOrchestrator as any, 'isDesktopAppFocused').mockReturnValue(true);

    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString(), userInitiated: true }, null, 2),
        'utf-8'
      );

      const provider = createProviderWithStubs({
        agentService: {
          getAgent: jest.fn().mockResolvedValue({ id: agentId, name: 'Agle', hidden: false }),
          sendSessionCompletedPushNotification,
        },
        taskService: {
          resolveTaskBySessionId: jest.fn().mockResolvedValue(null),
        },
      });
      (provider as any).chatHistoryService = {
        getConversationById: jest.fn().mockResolvedValue({
          messages: [{ role: 'user', content: 'Please verify mobile notification delivery.' }],
        }),
      };

      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          response_intent: 'complete_task',
          finalMessage: 'Mobile notification verification is ready.',
          proof: attachRespondProof(provider, agentId, sessionId),
        },
        { id: 'exec-respond-focused-push', sessionId, agentId } as any
      );

      expect(result.isError).toBe(false);
      await waitForCondition(() => sendSessionCompletedPushNotification.mock.calls.length === 1);
      expect(desktopNotificationSpy).not.toHaveBeenCalled();
      expect(sendSessionCompletedPushNotification).toHaveBeenCalledWith(
        agentId,
        'Agle',
        sessionId,
        'Mobile notification verification is ready.',
        'Please verify mobile notification delivery.',
        undefined,
        `/session-assets/${agentId}/${sessionId}/proofs/test-proof.png`
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('uses the proof thumbnail for an audio proof on image-only completion notifications', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `respond-audio-proof-${Date.now()}-`));
    const agentId = 'agent-audio-proof';
    const sessionId = 'session-audio-proof';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const audioAssetUri = `/session-assets/${agentId}/${sessionId}/proofs/result.wav`;
    const thumbnailAssetUri = `/session-assets/${agentId}/${sessionId}/proofs/result.png`;
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    const sendSessionCompletedPushNotification = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(chatOrchestrator as any, 'isDesktopAppFocused').mockReturnValue(true);

    try {
      fs.mkdirSync(path.join(sessionDir, 'proofs'), { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString(), userInitiated: true }, null, 2),
        'utf-8'
      );
      fs.writeFileSync(path.join(sessionDir, 'proofs', 'result.wav'), Buffer.from('audio'));
      fs.writeFileSync(
        path.join(sessionDir, 'proofs', 'result.png'),
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          'base64'
        )
      );

      const provider = createProviderWithStubs({
        agentService: {
          getAgent: jest.fn().mockResolvedValue({ id: agentId, name: 'Agle', hidden: false }),
          sendSessionCompletedPushNotification,
        },
        taskService: { resolveTaskBySessionId: jest.fn().mockResolvedValue(null) },
      });
      (provider as any).chatHistoryService = {
        getConversationById: jest.fn().mockResolvedValue({
          messages: [{ role: 'user', content: 'Confirm the generated sound.' }],
        }),
      };

      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          response_intent: 'complete_task',
          finalMessage: 'The audio proof is ready.',
          proof: {
            assetUri: audioAssetUri,
            mimeType: 'audio/wav',
            thumbnailAssetUri,
          },
        },
        { id: 'exec-respond-audio-proof', sessionId, agentId } as any
      );

      expect(result.isError).toBe(false);
      await waitForCondition(() => sendSessionCompletedPushNotification.mock.calls.length === 1);
      expect(sendSessionCompletedPushNotification).toHaveBeenCalledWith(
        agentId,
        'Agle',
        sessionId,
        'The audio proof is ready.',
        'Confirm the generated sound.',
        undefined,
        thumbnailAssetUri
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('sends mobile push for a background task completion', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `respond-push-task-${Date.now()}-`));
    const agentId = 'agent-background-task';
    const sessionId = 'session-background-task';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    const sendSessionCompletedPushNotification = jest.fn().mockResolvedValue(undefined);

    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString(), userInitiated: false }, null, 2),
        'utf-8'
      );

      const provider = createProviderWithStubs({
        agentService: {
          getAgent: jest.fn().mockResolvedValue({ id: agentId, name: 'Agle', hidden: false }),
          sendSessionCompletedPushNotification,
        },
        taskService: {
          resolveTaskBySessionId: jest.fn().mockResolvedValue({
            id: 'task-background',
            name: 'Verify scheduled notification',
            trigger: [{ type: 'time', frequency: 'once' }],
          }),
        },
      });
      (provider as any).chatHistoryService = {
        getConversationById: jest.fn().mockResolvedValue({
          messages: [{ role: 'user', content: 'Verify the scheduled notification.' }],
        }),
      };

      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          response_intent: 'complete_task',
          finalMessage: 'Scheduled notification verification complete.',
          proof: attachRespondProof(provider, agentId, sessionId),
        },
        { id: 'exec-respond-background-task', sessionId, agentId } as any
      );

      expect(result.isError).toBe(false);
      await waitForCondition(() => sendSessionCompletedPushNotification.mock.calls.length === 1);
      expect(sendSessionCompletedPushNotification).toHaveBeenCalledWith(
        agentId,
        'Agle',
        sessionId,
        'Scheduled notification verification complete.',
        'Verify the scheduled notification.',
        undefined,
        `/session-assets/${agentId}/${sessionId}/proofs/test-proof.png`
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('persists respond_to_user as a visible message when a matching assistant thought exists', async () => {
    const tmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), `respond-to-user-thought-dedupe-${Date.now()}-`)
    );
    const agentId = 'root-agent';
    const sessionId = 'session-final-message-after-thought';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const finalMessage =
      "I can respond as Iris, Thrshld AI's accounting operations assistant, with concise and audit-ready support.";

    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString() }, null, 2),
        'utf-8'
      );
      appendSessionTimelineEntry(sessionDir, {
        role: 'assistant',
        content: finalMessage,
        timestamp: new Date().toISOString(),
        metadata: {
          messageType: 'thought',
          providerItemType: 'agent_message',
        },
      });

      const provider = createProviderWithStubs();
      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          response_intent: 'complete_task',
          finalMessage,
          proof: attachRespondProof(provider, agentId, sessionId),
        },
        {
          id: 'exec-respond-visible-after-thought',
          sessionId,
          agentId,
        } as any
      );

      expect(result.isError).toBe(false);
      const entries = readRecentSessionTimelineEntries(sessionDir, {
        limit: 10,
        newestFirst: false,
      });
      const matchingAssistantEntries = entries.filter(
        entry => entry.role === 'assistant' && entry.content === finalMessage
      );
      expect(
        matchingAssistantEntries.some(entry => entry.metadata?.messageType === 'thought')
      ).toBe(true);
      expect(
        matchingAssistantEntries.some(entry => entry.metadata?.messageType === 'message')
      ).toBe(true);
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('persists the visible reply without emitting terminal session_finalized', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `respond-durable-before-finalize-`));
    const agentId = 'root-agent';
    const sessionId = 'session-durable-before-finalize';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const finalMessage = 'This reply must already be durable when finalization is observed.';
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'session-config.json'),
      JSON.stringify({ createdAt: new Date().toISOString() }),
      'utf-8'
    );

    const observedEvents: string[] = [];
    const subscriber = (event: Record<string, unknown>) => {
      if (typeof event.type === 'string') observedEvents.push(event.type);
    };
    chatOrchestrator.addSessionEventSubscriber(sessionId, subscriber);

    try {
      const provider = createProviderWithStubs();
      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          response_intent: 'complete_task',
          finalMessage,
          proof: attachRespondProof(provider, agentId, sessionId),
        },
        { id: 'exec-durable-before-finalize', sessionId, agentId } as any
      );

      expect(result.isError).toBe(false);
      expect(
        readRecentSessionTimelineEntries(sessionDir, { limit: 10 }).some(
          entry =>
            entry.role === 'assistant' &&
            entry.content === finalMessage &&
            entry.metadata?.messageType === 'message'
        )
      ).toBe(true);
      expect(observedEvents).toContain('message_added');
      expect(observedEvents).not.toContain('session_finalized');
    } finally {
      chatOrchestrator.removeSessionEventSubscriber(sessionId, subscriber);
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it.each(['draft', 'active'])(
    'allows manager completion claims while Eglit work is %s despite resolved local todos',
    async status => {
      const applyChatSessionTaskLifecycleEvent = jest.fn().mockResolvedValue(undefined);
      const provider = createProviderWithStubs({
        taskService: {
          resolveTaskBySessionId: jest
            .fn()
            .mockResolvedValue({ id: 'manager-task',  }),
          listTasks: jest.fn().mockResolvedValue([
            {
              id: 'employee-task',
              parentTaskId: 'manager-task',
              name: 'Match task preview typography',
              status,
              delegatedExecution: {
                role: 'manager',
                originSessionId: 'manager-session',
                reportedStatus: 'progress',
              },
            },
          ]),
          applyChatSessionTaskLifecycleEvent,
        },
      });
      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          response_intent: 'complete_task',
          finalMessage: 'Eglit is assigned; I will review the results.',
          proof: attachRespondProof(provider, 'manager-agent', 'manager-session'),
        },
        { id: 'manager-terminal', agentId: 'manager-agent', sessionId: 'manager-session' } as any
      );
      expect(result).toEqual(expect.objectContaining({ isError: false }));
      expect(applyChatSessionTaskLifecycleEvent).toHaveBeenCalled();
    }
  );

  it('allows explicit completion without scanning unresolved audit steps or requesting unnecessary clarification', async () => {
    const releaseProviderInvocations = jest
      .spyOn(chatOrchestrator, 'releaseProviderInvocationsForSession')
      .mockResolvedValue({ success: true, errors: [] });
    const checkCanFinalize = jest.fn().mockResolvedValue({
      canFinalize: false,
      error: 'Cannot finalize with active todos.',
      unresolvedMessage: 'The following todos are still active.',
      summary: {
        total: 1,
        pending: 1,
        inProgress: 0,
        processing: 0,
        completed: 0,
        cancelled: 0,
        allResolved: false,
        unresolvedIds: ['todo-1'],
        unresolvedItems: [
          {
            id: 'todo-1',
            content: 'Confirm the destination folder with the user',
            status: 'pending',
            type: 'todo',
          },
        ],
      },
    });
    const provider = createProviderWithStubs({
      sessionTodoService: { checkCanFinalize },
      taskService: { resolveTaskBySessionId: jest.fn().mockResolvedValue({ id: 'tracked-task' }) },
    });

    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'respond_to_user',
        response_intent: 'complete_task',
        finalMessage: 'All done.',
        followUpSuggestions: ['Anything else?'],
        proof: attachRespondProof(provider, 'agent-blocked-1', 'session-blocked-1'),
      },
      {
        id: 'exec-respond-blocked-1',
        sessionId: 'session-blocked-1',
        agentId: 'agent-blocked-1',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(checkCanFinalize).not.toHaveBeenCalled();
    expect(releaseProviderInvocations).toHaveBeenCalled();
  });

  it.each([
    ['pending', 'active'],
    ['completed', 'active'],
    ['pending', 'paused'],
    ['completed', 'paused'],
  ])(
    'delivers an exact conversational reply preserving %s todos and %s task status',
    async (todoStatus, taskStatus) => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'respond-conversational-'));
      const agentId = 'reply-agent';
      const sessionId = 'reply-session';
      const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
      const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
      const release = jest
        .spyOn(chatOrchestrator, 'releaseProviderInvocationsForSession')
        .mockResolvedValue({ success: true, errors: [] });
      const task = { id: 'unfinished-task', status: taskStatus,  };
      const checkCanFinalize = jest.fn().mockResolvedValue({ canFinalize: false });
      const listTasks = jest.fn().mockResolvedValue([{ id: 'unfinished-child', status: 'active' }]);
      const applyChatSessionTaskLifecycleEvent = jest.fn().mockResolvedValue(undefined);
      const sendSessionCompletedPushNotification = jest.fn();
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString() })
      );
      const todoPath = path.join(sessionDir, 'todo-list.json');
      const todos = JSON.stringify({ items: [{ id: 'pending-proof', status: todoStatus }] });
      fs.writeFileSync(todoPath, todos);
      appendSessionTimelineEntry(sessionDir, {
        role: 'assistant',
        content: 'A lengthy prior thought that must not replace this concise answer. '.repeat(10),
        timestamp: new Date().toISOString(),
        metadata: { messageType: 'thought' },
      });
      try {
        const provider = createProviderWithStubs({
          taskService: {
            resolveTaskBySessionId: jest.fn().mockResolvedValue(task),
            listTasks,
            applyChatSessionTaskLifecycleEvent,
          },
          sessionTodoService: { checkCanFinalize },
          agentService: { sendSessionCompletedPushNotification },
        });
        const result = await provider.executeTool(
          'p1_system',
          {
            action: 'respond_to_user',
            finalMessage: 'Live acceptance remains open.',
          },
          { id: 'reply-execution', agentId, sessionId } as any
        );
        expect(result.isError).toBe(false);
        expect(result._meta).toMatchObject({
          responseIntent: 'reply',
          finalMessage: 'Live acceptance remains open.',
        });
        expect(checkCanFinalize).not.toHaveBeenCalled();
        expect(listTasks).not.toHaveBeenCalled();
        expect(applyChatSessionTaskLifecycleEvent).not.toHaveBeenCalled();
        expect(sendSessionCompletedPushNotification).not.toHaveBeenCalled();
        expect(task.status).toBe(taskStatus);
        expect(fs.readFileSync(todoPath, 'utf8')).toBe(todos);
        expect(release).toHaveBeenCalledWith(sessionId, {
          reason: 'respond_to_user replied',
          disposition: 'completed',
        });
        expect(readRecentSessionTimelineEntries(sessionDir, { limit: 10 })).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              role: 'assistant',
              content: 'Live acceptance remains open.',
              metadata: expect.objectContaining({
                responseIntent: 'reply',
                messageType: 'message',
              }),
            }),
          ])
        );
      } finally {
        release.mockRestore();
        userDataSpy.mockRestore();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    }
  );

  it.each(['pending', 'cancelled', 'no-progress', 'paused', 'approval', 'awaiting-input', 'foreign-owner'])(
    'retains native reply ownership only for eligible todos (%s)', async state => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'native-todo-reply-'));
      const agentId = 'native-todo-agent';
      const sessionId = `native-todo-reply-${state}-${Date.now()}`;
      const streamId = `${sessionId}-stream`;
      const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
      const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(path.join(sessionDir, 'session-config.json'), JSON.stringify({
        createdAt: new Date().toISOString(), pausedByUser: state === 'paused',
      }));
      fs.writeFileSync(path.join(sessionDir, 'todo-list.json'), JSON.stringify({ items: [{
        id: 'marker', type: 'todo', status: state === 'cancelled' ? 'cancelled' : 'pending',
      }] }));
      appendSessionTimelineEntry(sessionDir, {
        role: 'user', content: 'Run the marker check.', timestamp: new Date().toISOString(),
      });
      if (state === 'no-progress') appendSessionTimelineEntry(sessionDir, {
        role: 'user', content: 'Reminder', timestamp: new Date().toISOString(),
        metadata: { source: 'pending_todo_automation', unresolvedTodoIds: ['marker'] },
      });
      chatOrchestrator.registerProviderInvocation(streamId, {
        agentId: state === 'foreign-owner' ? 'another-agent' : agentId,
        sessionId, sessionPath: sessionDir, startTime: Date.now(),
        pid: process.pid, status: 'active', provider: 'codex', model: 'test',
        awaitingUserMessage: state === 'awaiting-input',
      }, { persist: false });
      const mailbox = container.resolve(PendingUserMessageService as any) as any;
      const nativeMode = jest.spyOn(mailbox, 'usesNativeUserInput').mockReturnValue(true);
      const { PausedToolService } = require('../../../agent/paused-tool-service');
      const resolveService = container.resolve.bind(container);
      const approvals = jest.spyOn(container, 'resolve').mockImplementation((token: any) =>
        token === PausedToolService
          ? { listPendingApprovalSessionIds: () => state === 'approval' ? [sessionId] : [] }
          : resolveService(token)
      );
      const release = jest.spyOn(chatOrchestrator, 'releaseProviderInvocationsForSession')
        .mockResolvedValue({ success: true, errors: [] });
      try {
        const provider = createProviderWithStubs();
        const result = await provider.executeTool('p1_system', {
          action: 'respond_to_user', response_intent: 'reply', finalMessage: 'Marker turn finished.',
        }, { id: 'native-reply', agentId, sessionId } as any);
        expect(result.isError ? toolText(result) : null).toBeNull();
        const config = JSON.parse(fs.readFileSync(path.join(sessionDir, 'session-config.json'), 'utf8'));
        if (state === 'pending') {
          expect(release).not.toHaveBeenCalled();
          expect(config.terminalReason).toBeUndefined();
          expect(chatOrchestrator.getProviderInvocationEntry(streamId)?.status).toBe('active');
        } else {
          expect(release).toHaveBeenCalled();
          expect(config.terminalReason).toBe('completed');
        }
        expect(readRecentSessionTimelineEntries(sessionDir, { limit: 10 }).some(
          entry => entry.role === 'assistant' && entry.content === 'Marker turn finished.'
        )).toBe(true);
      } finally {
        nativeMode.mockRestore();
        approvals.mockRestore();
        release.mockRestore();
        chatOrchestrator.unregisterProviderInvocation(streamId, { persist: false });
        userDataSpy.mockRestore();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    }
  );

  it('rejects unknown response intent before consuming messages or releasing the provider', async () => {
    const release = jest
      .spyOn(chatOrchestrator, 'releaseProviderInvocationsForSession')
      .mockResolvedValue({ success: true, errors: [] });
    const resolveTaskBySessionId = jest.fn();
    try {
      const provider = createProviderWithStubs({ taskService: { resolveTaskBySessionId } });
      const result = await provider.executeTool(
        'p1_system',
        { action: 'respond_to_user', response_intent: 'skip_guards', finalMessage: 'Done.' },
        { agentId: 'invalid-agent', sessionId: 'invalid-session' } as any
      );
      expect(result.isError).toBe(true);
      expect(resolveTaskBySessionId).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
    } finally {
      release.mockRestore();
    }
  });

  it('suppresses request_clarification while the same session has a pending approval', async () => {
    const getSummary = jest.fn();
    const sendTaskClarificationRequiredPushNotification = jest.fn();
    const listPendingApprovalsForSession = jest.fn().mockReturnValue([
      {
        id: 'approval-pending-1',
        sessionId: 'session-approval-pending-1',
        status: 'pending',
      },
    ]);
    const provider = createProviderWithStubs({
      agentService: { sendTaskClarificationRequiredPushNotification },
      sessionTodoService: { getSummary },
      pausedToolService: { listPendingApprovalsForSession },
    });

    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'request_clarification',
        inputType: 'external_approval',
        summary: 'Can I perform the same approved action?',
      },
      {
        id: 'exec-request-clarification-approval-pending',
        sessionId: 'session-approval-pending-1',
        agentId: 'agent-approval-pending-1',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(toolText(result)).toContain('PENDING_APPROVAL');
    expect(result._meta).toMatchObject({
      approvalRequired: true,
      approvalStatus: 'pending',
      pendingApprovalId: 'approval-pending-1',
      pendingApprovalCount: 1,
      clarificationSuppressed: true,
      result: {
        status: 'pending_approval',
        pendingApprovalId: 'approval-pending-1',
        pendingApprovalCount: 1,
      },
    });
    expect(listPendingApprovalsForSession).toHaveBeenCalledWith('session-approval-pending-1');
    expect(getSummary).not.toHaveBeenCalled();
    expect(sendTaskClarificationRequiredPushNotification).not.toHaveBeenCalled();
  });

  it('does not treat a pending request_clarification waiter as a tool approval', async () => {
    const getSummary = jest.fn().mockResolvedValue({
      unresolvedItems: [
        {
          id: 'todo-waiting-clarify',
          content: 'Wait for the user reply',
          status: 'pending',
        },
      ],
    });
    const sendTaskClarificationRequiredPushNotification = jest.fn();
    const listPendingApprovalsForSession = jest.fn().mockReturnValue([
      {
        id: 'waiting-clarify-1',
        sessionId: 'session-waiting-clarify-1',
        status: 'pending',
        pausedType: 'manual',
        arguments: { action: 'request_clarification' },
      },
    ]);
    const provider = createProviderWithStubs({
      agentService: { sendTaskClarificationRequiredPushNotification },
      sessionTodoService: { getSummary },
      pausedToolService: { listPendingApprovalsForSession },
    });

    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'request_clarification',
        inputType: 'external_approval',
        summary: 'Which environment should I use?',
      },
      {
        id: 'exec-request-clarification-manual-waiter',
        sessionId: 'session-waiting-clarify-1',
        agentId: 'agent-waiting-clarify-1',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(toolText(result)).not.toContain('PENDING_APPROVAL');
    expect(toolText(result)).toContain('Question delivered to the user.');
    expect(getSummary).toHaveBeenCalledWith('agent-waiting-clarify-1', 'session-waiting-clarify-1');
    expect(sendTaskClarificationRequiredPushNotification).toHaveBeenCalled();
  });

  it('returns clarification without blocking or terminating the native provider', async () => {
    const getSummary = jest.fn().mockResolvedValue({
      unresolvedItems: [
        {
          id: 'todo-pr',
          content: 'Create or update GitHub PR with proof artifacts for the fix',
          status: 'pending',
          type: 'todo',
        },
      ],
    });
    const sessionId = `session-clarify-${Date.now()}`;
    const streamId = `test-system-clarify-${Date.now()}`;
    let stateWhenNotified: { status?: string; awaitingUserMessage?: boolean } | undefined;
    const sendTaskClarificationRequiredPushNotification = jest.fn().mockImplementation(async () => {
      const entry = chatOrchestrator.getProviderInvocationEntry(streamId);
      stateWhenNotified = entry
        ? {
            status: entry.status,
            awaitingUserMessage: entry.awaitingUserMessage,
          }
        : undefined;
    });
    const provider = createProviderWithStubs({
      agentService: { sendTaskClarificationRequiredPushNotification },
      sessionTodoService: { getSummary },
    });
    chatOrchestrator.registerProviderInvocation(
      streamId,
      {
        agentId: 'agent-clarify-1',
        sessionId,
        startTime: Date.now(),
        status: 'active',
      },
      { persist: false }
    );
    const pendingService = container.resolve(PendingUserMessageService as any) as {
      queue: (id: string, msg: string) => void;
      consumeAll: (id: string) => string[];
    };
    pendingService.consumeAll(sessionId);

    try {
      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'request_clarification',
          inputType: 'external_approval',
          summary: 'Need one branch-base decision before creating the PR.',
        },
        {
          id: 'exec-request-clarification-1',
          sessionId,
          agentId: 'agent-clarify-1',
        } as any
      );

      expect(result.isError).toBe(false);
      expect(toolText(result)).toContain('Question delivered to the user.');
      expect(getSummary).toHaveBeenCalledWith('agent-clarify-1', sessionId);
      expect(stateWhenNotified).toMatchObject({
        status: 'active',
      });
      expect(chatOrchestrator.getProviderInvocationEntry(streamId)).toBeDefined();
      expect((provider as any).toolApprovalService.registerUserInputRequest).toHaveBeenCalled();
      expect((provider as any).toolApprovalService.consumePendingApproval).not.toHaveBeenCalled();
      expect(
        (provider as any).toolApprovalService.waitForApprovalResolution
      ).not.toHaveBeenCalled();
    } finally {
      pendingService.consumeAll(sessionId);
      chatOrchestrator.unregisterProviderInvocation(streamId, { persist: false });
    }
  });

  it.each(['respond_to_user', 'request_clarification'])(
    'keeps agent coordination distinct at %s handoff',
    async action => {
      const sessionId = `coordination-handoff-${action}-${Date.now()}`;
      const pendingService = container.resolve(PendingUserMessageService as any) as any;
      pendingService.consumeAll(sessionId);
      pendingService.queue(sessionId, 'The verification slot is ready.', {
        source: 'agent_coordination',
      });
      const provider = createProviderWithStubs({});
      try {
        const result = await provider.executeTool(
          'p1_system',
          {
            action,
            finalMessage: 'Done',
            summary: 'Done',
            inputType: 'external_approval',
          },
          { id: 'coordination-handoff', sessionId, agentId: 'test-agent' } as any
        );
        expect(result._meta?.x_aglit_user_msg).toBeUndefined();
        expect(result._meta?.x_aglit_agent_messages).toEqual(['The verification slot is ready.']);
        expect(toolText(result)).toContain('[AGENT COORDINATION]');
        expect(toolText(result)).not.toContain('[USER MESSAGE]');
      } finally {
        pendingService.consumeAll(sessionId);
      }
    }
  );

  it('leaves follow-ups arriving during clarification publication queued for the next turn', async () => {
    const getSummary = jest.fn().mockResolvedValue({
      unresolvedItems: [
        {
          id: 'todo-queued-after-consume',
          content: 'Wait for the queued follow-up',
          status: 'pending',
        },
      ],
    });
    const sessionId = `session-clarify-queued-${Date.now()}`;
    const pendingService = container.resolve(PendingUserMessageService as any) as {
      queue: (id: string, msg: string) => void;
      consumeAll: (id: string) => string[];
    };
    pendingService.consumeAll(sessionId);
    const waitForApprovalResolution = jest.fn();
    const sendTaskClarificationRequiredPushNotification = jest.fn().mockImplementation(async () => {
      pendingService.queue(sessionId, 'Unlock the debugger and keep going.');
    });
    const provider = createProviderWithStubs({
      sessionTodoService: { getSummary },
      pausedToolService: { waitForApprovalResolution },
      agentService: { sendTaskClarificationRequiredPushNotification },
    });

    try {
      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'request_clarification',
          inputType: 'external_approval',
          summary: 'Need a follow-up before I can continue.',
        },
        {
          id: 'exec-request-clarification-queued-after-consume',
          sessionId,
          agentId: 'agent-clarify-queued',
        } as any
      );

      expect(result.isError).toBe(false);
      expect(toolText(result)).toContain('Question delivered to the user.');
      expect(waitForApprovalResolution).not.toHaveBeenCalled();
      expect(pendingService.consumeAll(sessionId)).toEqual(['Unlock the debugger and keep going.']);
    } finally {
      pendingService.consumeAll(sessionId);
    }
  });

  it('keeps one unresolved durable interaction until the user reply arrives', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `waiting-user-${Date.now()}-`));
    const agentId = 'agent-waiting-user';
    const sessionId = 'session-waiting-user';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'session-config.json'),
      JSON.stringify({ createdAt: new Date().toISOString() }),
      'utf8'
    );
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    let signalRegistered!: () => void;
    const registered = new Promise<void>(resolve => {
      signalRegistered = resolve;
    });
    let resolveWait!: (value: unknown) => void;
    const wait = new Promise(resolve => {
      resolveWait = resolve;
    });
    const registerUserInputRequest = jest.fn(() => signalRegistered());
    const waitForApprovalResolution = jest.fn(() => wait);
    const provider = createProviderWithStubs({
      sessionTodoService: {
        getSummary: jest.fn().mockResolvedValue({
          unresolvedItems: [{ id: 'todo-wait', content: 'Wait for target', status: 'pending' }],
        }),
      },
      pausedToolService: { registerUserInputRequest, waitForApprovalResolution },
    });

    try {
      const execution = provider.executeTool(
        'p1_system',
        {
          action: 'request_clarification',
          inputType: 'external_approval',
          summary: 'Which target should I use?',
        },
        { id: 'waiting-user-exec', sessionId, agentId } as any
      );

      await registered;
      expect(registerUserInputRequest).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'waiting-user-exec',
          pausedType: 'manual',
          manualActions: [],
          sessionId,
          arguments: expect.objectContaining({ action: 'request_clarification' }),
        })
      );
      expect(
        JSON.parse(fs.readFileSync(path.join(sessionDir, 'session-config.json'), 'utf8'))
          .awaitingUserMessage
      ).toBe(true);

      resolveWait({ status: 'approved', entry: { message: 'Use Iris.' } });
      const result = await execution;
      expect(toolText(result)).toContain('[USER MESSAGE] Use Iris.');
      expect((result as any)._meta.x_aglit_user_msg).toBe('Use Iris.');
      expect(
        JSON.parse(fs.readFileSync(path.join(sessionDir, 'session-config.json'), 'utf8'))
          .awaitingUserMessage
      ).toBe(false);
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('persists linked-task clarification without waiting for a user reply', async () => {
    const getSummary = jest.fn().mockResolvedValue({
      unresolvedItems: [
        {
          id: 'todo-linked-clarify',
          content: 'Wait for the user to choose the rollout target',
          status: 'pending',
          type: 'todo',
        },
      ],
    });
    const applyChatSessionTaskLifecycleEvent = jest.fn().mockResolvedValue({
      id: 'task-linked-clarify',
    });
    const provider = createProviderWithStubs({
      sessionTodoService: { getSummary },
      taskService: { applyChatSessionTaskLifecycleEvent },
    });
    const sessionId = `session-linked-clarify-${Date.now()}`;

    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'request_clarification',
        inputType: 'external_approval',
        summary: 'Choose the rollout target.',
      },
      {
        id: 'exec-request-clarification-linked',
        sessionId,
        agentId: 'agent-linked-clarify',
      } as any
    );

    expect(result.isError).toBe(false);
    expect(toolText(result)).toContain('Question delivered to the user.');
    expect((result as any)._meta).toMatchObject({
      action: 'request_clarification',
      success: true,
      taskId: 'task-linked-clarify',
    });
    expect(applyChatSessionTaskLifecycleEvent).toHaveBeenCalledWith(
      sessionId,
      'request_clarification',
      'Choose the rollout target.'
    );
    const pendingService =
      container.resolve<InstanceType<typeof PendingUserMessageService>>(PendingUserMessageService);
    expect((provider as any).toolApprovalService.waitForApprovalResolution).not.toHaveBeenCalled();
    expect(pendingService.hasWaiter(sessionId)).toBe(false);
  });

  it('speaks a concise local acknowledgement for email-backed request_clarification', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `clarification-voice-${Date.now()}-`));
    const agentId = 'agent-clarify-email';
    const sessionId = `session-email-clarify-${Date.now()}`;
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'session-config.json'),
      JSON.stringify({ voiceMode: true }),
      'utf-8'
    );
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    const getSummary = jest.fn().mockResolvedValue({
      unresolvedItems: [
        {
          id: 'todo-email-clarify',
          content: 'Wait for the user to confirm the branch base',
          status: 'pending',
          type: 'todo',
        },
      ],
    });
    const provider = createProviderWithStubs({
      sessionTodoService: { getSummary },
    });
    jest.spyOn(provider as any, 'postEmailRelayMessage').mockResolvedValue(undefined);
    const speakSpy = jest
      .spyOn((provider as any).avatarTool, 'execute')
      .mockResolvedValue({ content: [], isError: false } as any);

    const realResolve = container.resolve.bind(container);
    jest.spyOn(container, 'resolve').mockImplementation((token: any) => {
      if (token === TaskEmailRelayService) {
        return {
          getSessionRelayTarget: (targetSessionId: string) =>
            targetSessionId === sessionId
              ? {
                  threadId: 'thread-email-clarify',
                  toEmail: 'user@example.com',
                  subject: 'Need branch base',
                  references: [],
                }
              : null,
        } as any;
      }
      return realResolve(token);
    });

    const pendingService = container.resolve(PendingUserMessageService as any) as {
      queue: (id: string, msg: string) => void;
      consumeAll: (id: string) => string[];
    };
    pendingService.consumeAll(sessionId);

    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'request_clarification',
        inputType: 'external_approval',
        summary: 'Need one branch-base decision before creating the PR.',
      },
      {
        id: 'exec-request-clarification-email',
        sessionId,
        agentId,
      } as any
    );

    expect(result.isError).toBe(false);
    expect(speakSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'speak',
        text: 'Need one branch-base decision before creating the PR.',
      }),
      expect.objectContaining({
        sessionId,
      })
    );
    userDataSpy.mockRestore();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('persists a visible assistant clarification message before waiting for the user reply', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `request-clarification-${Date.now()}-`));
    const agentId = 'agent-clarify-visible';
    const sessionId = 'session-clarify-visible';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const getSummary = jest.fn().mockResolvedValue({
      unresolvedItems: [
        {
          id: 'todo-visible',
          content: 'Decide whether to resume the stopped task',
          status: 'pending',
          type: 'todo',
        },
      ],
    });
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString() }, null, 2),
        'utf-8'
      );

      const provider = createProviderWithStubs({
        sessionTodoService: { getSummary },
      });

      const pendingService = container.resolve(PendingUserMessageService as any) as {
        queue: (id: string, msg: string) => void;
        consumeAll: (id: string) => string[];
      };
      pendingService.consumeAll(sessionId);

      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'request_clarification',
          inputType: 'external_approval',
          summary: 'The Meridian smoke test stopped on a declined approval.',
          details: 'The three task todos are still pending, so I need direction before continuing.',
          questions: ['Do you want me to resume the Meridian smoke test now?'],
        },
        {
          id: 'exec-request-clarification-visible',
          sessionId,
          agentId,
        } as any
      );

      expect(result.isError).toBe(false);
      expect(toolText(result)).toContain('Question delivered to the user.');

      const timelinePath = path.join(sessionDir, 'timeline', 'chunk-000000.jsonl');
      const timeline = fs
        .readFileSync(timelinePath, 'utf-8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
      const clarificationMessage = timeline.find(
        (entry: any) =>
          entry.role === 'assistant' &&
          entry.metadata?.fromRequestClarificationTool === true &&
          entry.metadata?.messageType === 'message'
      );

      expect(clarificationMessage).toBeTruthy();
      expect(clarificationMessage.content).toContain(
        'The Meridian smoke test stopped on a declined approval.'
      );
      expect(clarificationMessage.content).toContain(
        'The three task todos are still pending, so I need direction before continuing.'
      );
      expect(clarificationMessage.content).toContain(
        'Do you want me to resume the Meridian smoke test now?'
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('persists the clarification prompt before waiting on the linked task', async () => {
    const tmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), `request-clarification-task-${Date.now()}-`)
    );
    const agentId = 'agent-clarify-task';
    const sessionId = 'session-clarify-task';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const timelinePath = path.join(sessionDir, 'timeline', 'chunk-000000.jsonl');
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString() }, null, 2),
        'utf-8'
      );

      const applyChatSessionTaskLifecycleEvent = jest.fn().mockImplementation(async () => {
        expect(fs.existsSync(timelinePath)).toBe(true);
        expect(fs.readFileSync(timelinePath, 'utf-8')).toContain(
          'Enter the six-digit code in the desktop stream.'
        );
        return { id: 'task-clarify-visible' };
      });
      const provider = createProviderWithStubs({
        sessionTodoService: {
          getSummary: jest.fn().mockResolvedValue({
            unresolvedItems: [{ id: 'todo', content: 'Validate task route', status: 'pending' }],
          }),
        },
        taskService: { applyChatSessionTaskLifecycleEvent },
      });

      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'request_clarification',
          inputType: 'physical_action',
          summary: 'Enter the six-digit code in the desktop stream.',
        },
        { id: 'exec-request-clarification-task', sessionId, agentId } as any
      );

      expect(result.isError).toBe(false);
      expect(applyChatSessionTaskLifecycleEvent).toHaveBeenNthCalledWith(
        1,
        sessionId,
        'request_clarification',
        'Enter the six-digit code in the desktop stream.'
      );
      expect(applyChatSessionTaskLifecycleEvent).toHaveBeenCalledTimes(1);
      expect(
        (provider as any).toolApprovalService.waitForApprovalResolution
      ).not.toHaveBeenCalled();
      expect(toolText(result)).toContain('Question delivered to the user.');
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('blocks request_clarification when there are no unresolved todos', async () => {
    const getSummary = jest.fn().mockResolvedValue({
      unresolvedItems: [],
    });
    const provider = createProviderWithStubs({
      sessionTodoService: { getSummary },
    });

    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'request_clarification',
        inputType: 'external_approval',
        summary: 'Need more detail.',
      },
      {
        id: 'exec-request-clarification-2',
        sessionId: 'session-clarify-none',
        agentId: 'agent-clarify-none',
      } as any
    );

    expect(result.isError).toBe(true);
    expect(toolText(result)).toContain(
      'request_clarification is only allowed when there are unresolved todos'
    );
    expect(getSummary).toHaveBeenCalledWith('agent-clarify-none', 'session-clarify-none');
  });

  it('rejects recoverable failures that do not identify genuinely external user input', async () => {
    const provider = createProviderWithStubs();
    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'request_clarification',
        summary: 'Local development is not running, so proof could not be captured.',
      },
      {
        id: 'exec-request-clarification-recoverable',
        sessionId: 'session-recoverable',
        agentId: 'agent-recoverable',
      } as any
    );

    expect(result.isError).toBe(true);
    expect(toolText(result)).toContain('Repair and retry recoverable auth');
  });

  it('does not generate audio for email-backed respond_to_user outside voice mode', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `respond-email-speak-${Date.now()}-`));
    const agentId = 'agent-respond-email';
    const sessionId = 'session-respond-email';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString(), voiceMode: false }, null, 2),
        'utf-8'
      );

      const provider = createProviderWithStubs();
      jest.spyOn(provider as any, 'postEmailRelayMessage').mockResolvedValue(undefined);
      const speakSpy = jest
        .spyOn((provider as any).avatarTool, 'execute')
        .mockResolvedValue({ content: [], isError: false } as any);
      const realResolve = container.resolve.bind(container);
      jest.spyOn(container, 'resolve').mockImplementation((token: any) => {
        if (token === TaskEmailRelayService) {
          return {
            getSessionRelayTarget: (targetSessionId: string) =>
              targetSessionId === sessionId
                ? {
                    threadId: 'thread-respond-email',
                    toEmail: 'user@example.com',
                    subject: 'Status update',
                    references: [],
                  }
                : null,
          } as any;
        }
        return realResolve(token);
      });

      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          response_intent: 'complete_task',
          finalMessage: 'Validation complete.',
          proof: attachRespondProof(provider, agentId, sessionId),
        },
        {
          id: 'exec-respond-email-speak',
          sessionId,
          agentId,
        } as any
      );

      expect(result.isError).toBe(false);
      expect(speakSpy).not.toHaveBeenCalled();
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('includes resolved proof screenshot in email-backed respond_to_user attachments', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `respond-email-proof-${Date.now()}-`));
    const agentId = 'agent-respond-proof';
    const sessionId = 'session-respond-proof';
    const toolExecutionId = 'exec-proof-image';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const proofPath = path.join(sessionDir, 'proofs', 'proof.png');
    const toolUseDir = path.join(sessionDir, 'tool-use');
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(path.dirname(proofPath), { recursive: true });
      fs.mkdirSync(toolUseDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString(), voiceMode: true }, null, 2),
        'utf-8'
      );
      await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
        .png()
        .toFile(proofPath);
      fs.writeFileSync(
        path.join(toolUseDir, `000_${toolExecutionId}.json`),
        JSON.stringify(
          {
            response: {
              _meta: {
                afterFrame: {
                  path: `/session-assets/${agentId}/${sessionId}/proofs/proof.png`,
                },
              },
            },
          },
          null,
          2
        ),
        'utf-8'
      );

      const provider = createProviderWithStubs();
      const emailSpy = jest
        .spyOn(provider as any, 'postEmailRelayMessage')
        .mockResolvedValue(undefined);

      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          response_intent: 'complete_task',
          finalMessage: 'Here is the proof.',
          proof: {
            imageAssetUri: `/session-assets/${agentId}/${sessionId}/proofs/proof.png`,
            caption: 'Visible completion proof',
          },
        },
        {
          id: 'exec-respond-email-proof',
          sessionId,
          agentId,
        } as any
      );

      expect(result.isError).toBe(false);
      expect(emailSpy).toHaveBeenCalledWith(
        sessionId,
        'Here is the proof.',
        expect.objectContaining({
          attachments: expect.arrayContaining([
            expect.objectContaining({
              name: 'Proof screenshot.png',
              mimeType: 'image/png',
              size: expect.any(Number),
              localPath: proofPath,
            }),
          ]),
        })
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('builds agent-scoped proof image URLs for mobile completion notifications', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `respond-proof-url-${Date.now()}-`));
    const agentId = 'agent-respond-proof-url';
    const sessionId = 'session-respond-proof-url';
    const toolExecutionId = 'exec-proof-image-url';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const proofPath = path.join(sessionDir, 'proofs', 'proof image.png');
    const toolUseDir = path.join(sessionDir, 'tool-use');
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(path.dirname(proofPath), { recursive: true });
      fs.mkdirSync(toolUseDir, { recursive: true });
      await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
        .png()
        .toFile(proofPath);
      fs.writeFileSync(
        path.join(toolUseDir, `000_${toolExecutionId}.json`),
        JSON.stringify(
          {
            response: {
              _meta: {
                afterFrame: {
                  path: `/session-assets/${agentId}/${sessionId}/proofs/proof%20image.png`,
                },
              },
            },
          },
          null,
          2
        ),
        'utf-8'
      );

      const provider = createProviderWithStubs();
      const proofImage = await (provider as any).resolveRespondToUserProofImage({
        targetAgentId: agentId,
        sessionId,
        explicitProofImageAssetUri: `/session-assets/${agentId}/${sessionId}/proofs/proof%20image.png`,
      });

      expect(proofImage).toEqual({
        path: proofPath,
        url: `/session-assets/${agentId}/${sessionId}/proofs/proof%20image.png`,
      });
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('uses the requested proof crop as the canonical notification and email image', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `respond-proof-crop-${Date.now()}-`));
    const agentId = 'agent-respond-proof-crop';
    const sessionId = 'session-respond-proof-crop';
    const toolExecutionId = 'exec-proof-crop';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const proofPath = path.join(sessionDir, 'proofs', 'full-proof.png');
    const toolUseDir = path.join(sessionDir, 'tool-use');
    const sourceAssetUri = `/session-assets/${agentId}/${sessionId}/proofs/full-proof.png`;
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(path.dirname(proofPath), { recursive: true });
      fs.mkdirSync(toolUseDir, { recursive: true });
      await sharp({ create: { width: 200, height: 100, channels: 3, background: '#ffffff' } })
        .png()
        .toFile(proofPath);
      fs.writeFileSync(
        path.join(toolUseDir, `000_${toolExecutionId}.json`),
        JSON.stringify({ response: { _meta: { afterFrame: { path: sourceAssetUri } } } }),
        'utf-8'
      );

      const provider = createProviderWithStubs();
      const proofImage = await (provider as any).resolveRespondToUserProofImage({
        targetAgentId: agentId,
        sessionId,
        explicitProofImageAssetUri: sourceAssetUri,
        proofBoundingBox: { x: 0.25, y: 0.2, width: 0.5, height: 0.6 },
      });

      expect(proofImage.url).toMatch(
        new RegExp(`^/session-assets/${agentId}/${sessionId}/proof-crops/full-proof-`)
      );
      await expect(sharp(proofImage.path).metadata()).resolves.toMatchObject({
        width: 100,
        height: 60,
      });
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('canonicalizes a legacy agent-scoped proof alias backed by global session storage', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `respond-global-proof-${Date.now()}-`));
    const agentId = 'agent-global-proof';
    const sessionId = 'session-global-proof';
    const proofPath = path.join(tmpRoot, 'sessions', sessionId, 'proofs', 'proof.png');
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(path.dirname(proofPath), { recursive: true });
      await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
        .png()
        .toFile(proofPath);

      const provider = createProviderWithStubs();
      const proofImage = await (provider as any).resolveRespondToUserProofImage({
        targetAgentId: agentId,
        sessionId,
        explicitProofImageAssetUri: `/session-assets/${agentId}/${sessionId}/proofs/proof.png`,
      });

      expect(proofImage).toEqual({
        path: proofPath,
        url: `/session-assets/sessions/${sessionId}/proofs/proof.png`,
      });
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('does not append a separate proof screenshot when a visual attachment is already present', async () => {
    const tmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), `respond-email-existing-visual-${Date.now()}-`)
    );
    const agentId = 'agent-respond-existing-visual';
    const sessionId = 'session-respond-existing-visual';
    const toolExecutionId = 'exec-proof-image';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const proofPath = path.join(sessionDir, 'proofs', 'proof.png');
    const previewPath = path.join(sessionDir, 'downloads', 'preview.png');
    const toolUseDir = path.join(sessionDir, 'tool-use');
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(path.dirname(proofPath), { recursive: true });
      fs.mkdirSync(path.dirname(previewPath), { recursive: true });
      fs.mkdirSync(toolUseDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString(), voiceMode: true }, null, 2),
        'utf-8'
      );
      await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
        .png()
        .toFile(proofPath);
      await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
        .png()
        .toFile(previewPath);
      fs.writeFileSync(
        path.join(toolUseDir, `000_${toolExecutionId}.json`),
        JSON.stringify(
          {
            response: {
              _meta: {
                afterFrame: {
                  path: `/session-assets/${agentId}/${sessionId}/proofs/proof.png`,
                },
              },
            },
          },
          null,
          2
        ),
        'utf-8'
      );

      const provider = createProviderWithStubs();
      const emailSpy = jest
        .spyOn(provider as any, 'postEmailRelayMessage')
        .mockResolvedValue(undefined);

      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          response_intent: 'complete_task',
          finalMessage: 'Here is the model.',
          proof: {
            imageAssetUri: `/session-assets/${agentId}/${sessionId}/proofs/proof.png`,
          },
          attachments: [{ label: 'preview.png', path: previewPath }],
        },
        {
          id: 'exec-respond-email-existing-visual',
          sessionId,
          agentId,
        } as any
      );

      expect(result.isError).toBe(false);
      const emailOptions = emailSpy.mock.calls[0]?.[2] as { attachments?: Array<{ name: string }> };
      expect(emailOptions.attachments).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'preview.png',
          }),
        ])
      );
      expect(
        emailOptions.attachments?.some(attachment => attachment.name === 'Proof screenshot.png')
      ).toBe(false);
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('resolves proof screenshots from nested execute_tools child results', async () => {
    const tmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), `respond-email-nested-proof-${Date.now()}-`)
    );
    const agentId = 'agent-respond-nested-proof';
    const sessionId = 'session-respond-nested-proof';
    const toolExecutionId = 'exec-aggregate-proof';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const proofPath = path.join(sessionDir, 'proofs', 'browser-proof.png');
    const toolUseDir = path.join(sessionDir, 'tool-use');
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(path.dirname(proofPath), { recursive: true });
      fs.mkdirSync(toolUseDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString(), voiceMode: true }, null, 2),
        'utf-8'
      );
      await sharp({ create: { width: 40, height: 40, channels: 3, background: '#ffffff' } })
        .png()
        .toFile(proofPath);
      fs.writeFileSync(
        path.join(toolUseDir, `000_${toolExecutionId}.json`),
        JSON.stringify(
          {
            response: {
              _meta: {},
              responsePayload: {
                results: [
                  {
                    result: {
                      _meta: {
                        afterFrame: {
                          path: `/session-assets/${agentId}/${sessionId}/proofs/browser-proof.png`,
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
          null,
          2
        ),
        'utf-8'
      );

      const provider = createProviderWithStubs();
      const emailSpy = jest
        .spyOn(provider as any, 'postEmailRelayMessage')
        .mockResolvedValue(undefined);

      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          response_intent: 'complete_task',
          finalMessage: 'Here is the proof.',
          proof: {
            imageAssetUri: `/session-assets/${agentId}/${sessionId}/proofs/browser-proof.png`,
          },
        },
        {
          id: 'exec-respond-email-nested-proof',
          sessionId,
          agentId,
        } as any
      );

      expect(result.isError).toBe(false);
      expect(emailSpy).toHaveBeenCalledWith(
        sessionId,
        'Here is the proof.',
        expect.objectContaining({
          attachments: expect.arrayContaining([
            expect.objectContaining({
              name: 'Proof screenshot.png',
              localPath: proofPath,
            }),
          ]),
        })
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('generates audio for email-backed respond_to_user in voice mode', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `respond-email-voice-${Date.now()}-`));
    const agentId = 'agent-respond-voice';
    const sessionId = 'session-respond-voice';
    const sessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({ createdAt: new Date().toISOString(), voiceMode: true }, null, 2),
        'utf-8'
      );

      const provider = createProviderWithStubs();
      jest.spyOn(provider as any, 'postEmailRelayMessage').mockResolvedValue(undefined);
      const speakSpy = jest
        .spyOn((provider as any).avatarTool, 'execute')
        .mockResolvedValue({ content: [], isError: false } as any);
      const realResolve = container.resolve.bind(container);
      jest.spyOn(container, 'resolve').mockImplementation((token: any) => {
        if (token === TaskEmailRelayService) {
          return {
            getSessionRelayTarget: (targetSessionId: string) =>
              targetSessionId === sessionId
                ? {
                    threadId: 'thread-respond-voice',
                    toEmail: 'user@example.com',
                    subject: 'Voice session status',
                    references: [],
                  }
                : null,
          } as any;
        }
        return realResolve(token);
      });

      const result = await provider.executeTool(
        'p1_system',
        {
          action: 'respond_to_user',
          response_intent: 'complete_task',
          finalMessage: 'All set.',
          proof: attachRespondProof(provider, agentId, sessionId),
        },
        {
          id: 'exec-respond-email-voice',
          sessionId,
          agentId,
        } as any
      );

      expect(result.isError).toBe(false);
      expect(speakSpy).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'speak', text: 'All set.' }),
        expect.objectContaining({ sessionId })
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('sets chat title on the explicit top-level remote session path', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `set-chat-title-${Date.now()}-`));
    const agentId = 'root-agent';
    const sessionId = 'session-title-top-level';
    const topLevelSessionDir = path.join(tmpRoot, 'sessions', sessionId);
    const agentSessionDir = path.join(tmpRoot, 'agents', agentId, 'sessions', sessionId);
    const title = 'Remote chat continuation';

    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(topLevelSessionDir, { recursive: true });
      fs.mkdirSync(agentSessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(topLevelSessionDir, 'session-config.json'),
        JSON.stringify(
          { createdAt: new Date().toISOString(), title: 'New chat' },
          null,
          2
        ),
        'utf-8'
      );
      fs.writeFileSync(
        path.join(agentSessionDir, 'session-config.json'),
        JSON.stringify(
          { createdAt: new Date().toISOString(), title: 'Agent scoped title' },
          null,
          2
        ),
        'utf-8'
      );

      const provider = createProviderWithStubs();
      const result = await provider.executeTool('p1_system', { action: 'set_chat_title', title }, {
        id: 'exec-title-1',
        sessionId,
        agentId,
        metadata: {
          sessionPath: topLevelSessionDir,
          conversationSessionPath: topLevelSessionDir,
        },
      } as any);

      expect(result.isError).toBe(false);

      await waitForCondition(() => {
        const sessionConfig = JSON.parse(
          fs.readFileSync(path.join(topLevelSessionDir, 'session-config.json'), 'utf-8')
        );
        return sessionConfig.title === title;
      });

      const topLevelConfig = JSON.parse(
        fs.readFileSync(path.join(topLevelSessionDir, 'session-config.json'), 'utf-8')
      );
      const agentConfig = JSON.parse(
        fs.readFileSync(path.join(agentSessionDir, 'session-config.json'), 'utf-8')
      );
      expect(topLevelConfig.title).toBe(title);
      expect(agentConfig.title).toBe('Agent scoped title');
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    'preserves an unlinked resumed title and task metadata (createTask=%s)',
    async createTask => {
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'preserve-resume-title-'));
      const sessionId = 'session-resumed-title';
      const sessionDir = path.join(tmpRoot, 'sessions', sessionId);
      const title = 'Investigate stopped sessions';
      const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
      const ensureTaskForChatSession = jest
        .fn()
        .mockResolvedValue({ taskId: 'task-existing', workspaceId: 'workspace-current' });
      const syncChatSessionTaskMetadata = jest.fn().mockResolvedValue(null);
      try {
        fs.mkdirSync(sessionDir, { recursive: true });
        fs.writeFileSync(
          path.join(sessionDir, 'session-config.json'),
          JSON.stringify({
            title,
            titleSource: 'agent',
            workspaceId: 'workspace-current',
          })
        );
        const provider = createProviderWithStubs({
          taskService: {
            ensureTaskForChatSession,
            syncChatSessionTaskMetadata,
            resolveTaskBySessionId: jest.fn().mockResolvedValue(null),
          },
        });
        const result = await provider.executeTool(
          'p1_system',
          {
            action: 'set_chat_title',
            title: 'Rejected by user',
            createTask,
          },
          {
            id: 'exec-resume-title',
            sessionId,
            agentId: 'root-agent',
            metadata: {
              sessionPath: sessionDir,
              conversationSessionPath: sessionDir,
            },
          } as any
        );
        expect(result.isError).toBe(false);
        expect(parseToolJson<any>(result)).toMatchObject({ title, createTask });
        expect(
          JSON.parse(fs.readFileSync(path.join(sessionDir, 'session-config.json'), 'utf-8')).title
        ).toBe(title);
        expect(syncChatSessionTaskMetadata).toHaveBeenCalledWith(sessionId, { title });
        if (createTask)
          expect(ensureTaskForChatSession).toHaveBeenCalledWith(expect.objectContaining({ title }));
        else expect(ensureTaskForChatSession).not.toHaveBeenCalled();
      } finally {
        userDataSpy.mockRestore();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      }
    }
  );

  it('preserves a linked task title when a later invocation sets Continue...', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `preserve-linked-title-${Date.now()}-`));
    const agentId = 'root-agent';
    const sessionId = 'session-linked-title';
    const sessionDir = path.join(tmpRoot, 'sessions', sessionId);
    const existingTitle = 'Revise root agent prompt';

    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify(
          {
            createdAt: new Date().toISOString(),
            title: existingTitle,
            titleSource: 'agent',
            taskId: 'task-linked',
            ticketId: 'AGLE-2122',
            ticketNumber: 2122,
          },
          null,
          2
        ),
        'utf-8'
      );

      const provider = createProviderWithStubs({
        taskService: {
          resolveTaskBySessionId: jest.fn().mockResolvedValue({
            id: 'task-linked',
            ticketId: 'AGLE-2122',
            ticketNumber: 2122,
            name: existingTitle,
          }),
          syncChatSessionTaskMetadata: jest.fn().mockResolvedValue(null),
        },
      });
      const result = await provider.executeTool(
        'p1_system',
        { action: 'set_chat_title', title: 'Continue terminal work' },
        {
          id: 'exec-title-preserve-linked',
          sessionId,
          agentId,
          metadata: {
            sessionPath: sessionDir,
            conversationSessionPath: sessionDir,
          },
        } as any
      );

      expect(result.isError).toBe(false);
      const sessionConfig = JSON.parse(
        fs.readFileSync(path.join(sessionDir, 'session-config.json'), 'utf-8')
      );
      expect(sessionConfig.title).toBe(existingTitle);
      expect(sessionConfig.titleSource).toBe('agent');
      expect(result._meta?.result).toEqual(
        expect.objectContaining({ success: true, title: existingTitle, createTask: false })
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('preserves a user-owned title when the agent sets its automatic chat title', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `preserve-chat-title-${Date.now()}-`));
    const agentId = 'root-agent';
    const sessionId = 'session-user-owned-title';
    const sessionDir = path.join(tmpRoot, 'sessions', sessionId);
    const userTitle = 'Pinned by the user';

    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify(
          {
            createdAt: new Date().toISOString(),
            title: userTitle,
            titleSource: 'user',
          },
          null,
          2
        ),
        'utf-8'
      );

      const provider = createProviderWithStubs();
      const result = await provider.executeTool(
        'p1_system',
        { action: 'set_chat_title', title: 'Automatic agent title' },
        {
          id: 'exec-title-preserve-user',
          sessionId,
          agentId,
          metadata: {
            sessionPath: sessionDir,
            conversationSessionPath: sessionDir,
          },
        } as any
      );

      expect(result.isError).toBe(false);
      const sessionConfig = JSON.parse(
        fs.readFileSync(path.join(sessionDir, 'session-config.json'), 'utf-8')
      );
      expect(sessionConfig.title).toBe(userTitle);
      expect(sessionConfig.titleSource).toBe('user');
      expect(result._meta?.result).toEqual(
        expect.objectContaining({ success: true, title: userTitle })
      );
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('does not create a task for an ordinary chat title', async () => {
    const ensureTaskForChatSession = jest.fn();
    const resolveTaskBySessionId = jest.fn().mockResolvedValue(null);
    const syncChatSessionTaskMetadata = jest.fn().mockResolvedValue(null);
    const provider = createProviderWithStubs({
      taskService: {
        ensureTaskForChatSession,
        resolveTaskBySessionId,
        syncChatSessionTaskMetadata,
      },
    });

    const result = await provider.executeTool(
      'p1_system',
      { action: 'set_chat_title', title: 'Answer a quick question' },
      { id: 'exec-title-untracked', sessionId: 'session-untracked', agentId: 'root-agent' } as any
    );

    expect(result.isError).toBe(false);
    expect(ensureTaskForChatSession).not.toHaveBeenCalled();
    expect(parseToolJson<any>(result)).toMatchObject({ createTask: false });
  });

  it('creates a linked task in the chat workspace only when explicitly requested', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `set-chat-title-task-${Date.now()}-`));
    const sessionId = 'session-tracked';
    const sessionDir = path.join(tmpRoot, 'agents', 'root-agent', 'sessions', sessionId);
    const userDataSpy = jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(tmpRoot);
    const ensureTaskForChatSession = jest.fn().mockResolvedValue({
      taskId: 'task-explicit',
      ticketId: 'AGLE-42',
      ticketNumber: 42,
    });
    const syncChatSessionTaskMetadata = jest.fn().mockResolvedValue(null);

    try {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'session-config.json'),
        JSON.stringify({  }),
        'utf-8'
      );
      const provider = createProviderWithStubs({
        taskService: { ensureTaskForChatSession, syncChatSessionTaskMetadata },
      });
      const sessionEvents: Array<Record<string, unknown>> = [];
      const sessionEventSubscriber = (event: Record<string, unknown>) => {
        sessionEvents.push(event);
      };
      chatOrchestrator.addSessionEventSubscriber(sessionId, sessionEventSubscriber);

      const result = await provider
        .executeTool(
          'p1_system',
          { action: 'set_chat_title', title: 'Ship notification repair', createTask: true },
          { id: 'exec-title-tracked', sessionId, agentId: 'root-agent' } as any
        )
        .finally(() => {
          chatOrchestrator.removeSessionEventSubscriber(sessionId, sessionEventSubscriber);
        });

      expect(result.isError).toBe(false);
      expect(ensureTaskForChatSession).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId,
          agentId: 'root-agent',
          title: 'Ship notification repair',
        })
      );
      expect(parseToolJson<any>(result)).toMatchObject({
        createTask: true,
        taskId: 'task-explicit',
        ticketId: 'AGLE-42',
      });
      expect(sessionEvents).toContainEqual(
        expect.objectContaining({
          type: 'session_title_updated',
          title: 'Ship notification repair',
          taskId: 'task-explicit',
          ticketId: 'AGLE-42',
          ticketNumber: 42,
        })
      );
      expect(
        JSON.parse(fs.readFileSync(path.join(sessionDir, 'session-config.json'), 'utf-8'))
      ).toMatchObject({
        taskId: 'task-explicit',
        ticketId: 'AGLE-42',
        ticketNumber: 42,
        title: 'Ship notification repair',
      });
    } finally {
      userDataSpy.mockRestore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('requires biometric approval for local tool approvals', async () => {
    const approvePendingTool = jest.fn().mockResolvedValue({ success: true });
    const provider = createProviderWithStubs({
      agentService: { approvePendingTool },
    });
    const biometricSpy = jest
      .spyOn(biometricApproval, 'requireBiometricToolApproval')
      .mockResolvedValue({ success: true });

    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'approve',
        toolExecutionId: 'tool-local-1',
        tool: {
          name: 'p1_browser',
          arguments: {},
        },
      },
      {
        id: 'exec-local-1',
        sessionId: 'session-local-1',
        agentId: 'agent-local-1',
        isRemoteSession: false,
      } as any
    );

    expect(result.isError).toBe(false);
    expect(biometricSpy).toHaveBeenCalledTimes(1);
    expect(approvePendingTool).toHaveBeenCalledTimes(1);
    expect(approvePendingTool).toHaveBeenCalledWith(
      'agent-local-1',
      'tool-local-1',
      expect.any(Object),
      undefined
    );
  });

  it('skips biometric approval for remote-session tool approvals', async () => {
    const approvePendingTool = jest.fn().mockResolvedValue({ success: true });
    const provider = createProviderWithStubs({
      agentService: { approvePendingTool },
    });
    const biometricSpy = jest
      .spyOn(biometricApproval, 'requireBiometricToolApproval')
      .mockResolvedValue({ success: true });

    const result = await provider.executeTool(
      'p1_system',
      {
        action: 'approve',
        toolExecutionId: 'tool-remote-1',
        tool: {
          name: 'p1_browser',
          arguments: {},
        },
      },
      {
        id: 'exec-remote-1',
        sessionId: 'session-remote-1',
        agentId: 'agent-remote-1',
        isRemoteSession: true,
      } as any
    );

    expect(result.isError).toBe(false);
    expect(biometricSpy).not.toHaveBeenCalled();
    expect(approvePendingTool).toHaveBeenCalledTimes(1);
    expect(approvePendingTool).toHaveBeenCalledWith(
      'agent-remote-1',
      'tool-remote-1',
      expect.any(Object),
      undefined
    );
  });
});
