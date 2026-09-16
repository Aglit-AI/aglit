/// <reference types="jest" />
/** @jest-environment node */

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

if (!(globalThis as any).ReadableStream) {
  (globalThis as any).ReadableStream = ReadableStream;
}
if (!(globalThis as any).MessagePort) {
  (globalThis as any).MessagePort = MessagePort;
}
if (!(globalThis as any).MessageChannel) {
  (globalThis as any).MessageChannel = MessageChannel;
}

import 'reflect-metadata';

import { container } from 'tsyringe';

import { createDesktopAppTestHarness } from '../../testing/ipc-test-harness';
import { APPROVAL_INTENT_CLASSIFIER_AGENT_ID } from './system-agents';
import { PendingUserMessageService } from '../chat/pending-user-message-service';
import * as chatOrchestratorService from '../chat/chat-orchestrator-service';
import { PausedToolService, type PendingApprovalEntry } from './paused-tool-service';
import * as biometricApproval from '../tool/first-party-providers/system/tools/biometric-approval';

function buildPendingApproval(overrides: Partial<PendingApprovalEntry> = {}): PendingApprovalEntry {
  const toolName = overrides.toolName ?? 'p1_system';
  return {
    id: 'tool-exec-test',
    agentId: 'root-agent',
    toolName,
    presentation: {
      resolvedToolId: toolName,
      displayName: toolName,
      actionLabel: null,
      appIcon: null,
      appId: null,
      ...(overrides.presentation ?? {}),
    },
    arguments: {},
    sessionId: 'test-session-reject-reason',
    requestedAt: new Date().toISOString(),
    status: 'pending',
    ...overrides,
  };
}

describe('AgentManagementService - rejection reason plumbing', () => {
  const sessionId = 'test-session-reject-reason';
  const agentId = 'root-agent';

  beforeEach(() => {
    container.resolve(PendingUserMessageService).clearAll();
  });

  afterEach(() => {
    container.resolve(PendingUserMessageService).clearAll();
    jest.restoreAllMocks();
  });

  it('queues non-approval user messages as rejection reason exactly once', async () => {
    const harness = await createDesktopAppTestHarness();
    const executeToolSpy = jest.spyOn(harness.toolsProviderService, 'executeTool');
    const originalExecuteTool = harness.toolsProviderService.executeTool.bind(
      harness.toolsProviderService
    );
    executeToolSpy.mockImplementation(async (toolId: string, args: any, meta: any) => {
      if (
        toolId === 'p1_chat' &&
        args?.action === 'send_message' &&
        args?.agentId === APPROVAL_INTENT_CLASSIFIER_AGENT_ID
      ) {
        return {
          isError: false,
          content: [
            {
              type: 'text',
              text: '{"action":"reject","confidence":"high","reason":"Use meshy instead."}',
            },
          ],
        } as any;
      }
      return originalExecuteTool(toolId as any, args, meta);
    });

    const pausedToolService = (harness.agentManagementService as any)
      .toolApprovalService as PausedToolService;
    (pausedToolService as any).stopStreamsForPendingApproval = jest.fn();

    pausedToolService.registerPendingApproval(
      buildPendingApproval({
        id: 'tool-exec-reject-1',
        agentId,
        toolName: 'p1_custom',
        presentation: {
          resolvedToolId: 'p1_custom',
          displayName: 'Custom Tool',
          actionLabel: null,
          appIcon: null,
          appId: null,
        },
        arguments: {
          action: 'execute',
          toolName: 'custom_web_meshy_ai',
        },
        sessionId,
      })
    );

    const rejectionReason = 'Use meshy instead.';
    const resolution = await harness.agentManagementService.resolvePendingApprovalFromUserMessage({
      sessionId,
      message: rejectionReason,
    });

    expect(resolution.handled).toBe(true);
    expect(resolution.success).toBe(true);
    expect(resolution.action).toBe('reject');
    expect(resolution.reason).toBe('Use meshy instead.');
    expect(resolution.intentSource).toBe('llm');
    expect(executeToolSpy).toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agentId: APPROVAL_INTENT_CLASSIFIER_AGENT_ID,
      }),
      expect.objectContaining({
        agentId: APPROVAL_INTENT_CLASSIFIER_AGENT_ID,
      })
    );

    const pendingUserMessageService = container.resolve(PendingUserMessageService);
    const queuedMessages = pendingUserMessageService.consumeAll(sessionId);
    expect(queuedMessages).toEqual([rejectionReason]);
    expect(pendingUserMessageService.consumePending(sessionId)).toBeNull();
  });

  it('does not queue rejection reason when user explicitly approves', async () => {
    const harness = await createDesktopAppTestHarness();
    const executeToolSpy = jest.spyOn(harness.toolsProviderService, 'executeTool');
    const pausedToolService = (harness.agentManagementService as any)
      .toolApprovalService as PausedToolService;
    (pausedToolService as any).stopStreamsForPendingApproval = jest.fn();

    pausedToolService.registerPendingApproval(
      buildPendingApproval({
        id: 'tool-exec-approve-1',
        agentId,
        toolName: 'p1_system',
        arguments: {
          action: 'wait',
        },
        sessionId,
      })
    );

    const resolution = await harness.agentManagementService.resolvePendingApprovalFromUserMessage({
      sessionId,
      message: 'approve',
    });

    expect(resolution.handled).toBe(true);
    expect(resolution.action).toBe('approve');
    expect(resolution.intentSource).toBe('regex');
    expect(executeToolSpy).not.toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agentId: APPROVAL_INTENT_CLASSIFIER_AGENT_ID,
      }),
      expect.anything()
    );

    const queuedMessages = container.resolve(PendingUserMessageService).consumeAll(sessionId);
    expect(queuedMessages).toEqual([]);
  });

  it('blocks message-based approve when biometric approval fails', async () => {
    const harness = await createDesktopAppTestHarness();
    const pausedToolService = (harness.agentManagementService as any)
      .toolApprovalService as PausedToolService;
    (pausedToolService as any).stopStreamsForPendingApproval = jest.fn();

    jest.spyOn(biometricApproval, 'requireBiometricToolApproval').mockResolvedValue({
      success: false,
      error: 'Touch ID is required to approve tools.',
    });

    pausedToolService.registerPendingApproval(
      buildPendingApproval({
        id: 'tool-exec-approve-biometric-1',
        agentId,
        toolName: 'p1_system',
        arguments: { action: 'wait' },
        sessionId,
      })
    );

    const resolution = await harness.agentManagementService.resolvePendingApprovalFromUserMessage({
      sessionId,
      message: 'approve',
    });

    expect(resolution.handled).toBe(true);
    expect(resolution.success).toBe(false);
    expect(resolution.action).toBe('approve');
    expect(resolution.error).toContain('Touch ID');
    expect(pausedToolService.listPendingApprovalsForSession(sessionId)).toHaveLength(1);
  });

  it('includes rejection reason in the immediate tool_error payload', async () => {
    const harness = await createDesktopAppTestHarness();
    const pausedToolService = (harness.agentManagementService as any)
      .toolApprovalService as PausedToolService;
    (pausedToolService as any).stopStreamsForPendingApproval = jest.fn();

    const emitSpy = jest.spyOn(chatOrchestratorService, 'emitEventToSession').mockReturnValue(true);

    pausedToolService.registerPendingApproval(
      buildPendingApproval({
        id: 'tool-exec-immediate-reason-1',
        agentId,
        toolName: 'p1_custom',
        presentation: {
          resolvedToolId: 'p1_custom',
          displayName: 'Custom Tool',
          actionLabel: null,
          appIcon: null,
          appId: null,
        },
        arguments: {
          action: 'invoke',
          x_aglit_tool_name: 'custom_web_meshy_ai',
        },
        sessionId,
      })
    );

    const rejectionReason = 'Use chatgpt to clean and T-pose first';
    await harness.agentManagementService.rejectPendingTool(
      agentId,
      'tool-exec-immediate-reason-1',
      rejectionReason
    );

    expect(emitSpy).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({
        type: 'tool_error',
        data: expect.objectContaining({
          error: rejectionReason,
          result: expect.objectContaining({
            isError: false,
            _meta: expect.objectContaining({
              approvalRejected: true,
              x_aglit_user_msg: rejectionReason,
            }),
          }),
        }),
      })
    );
  });

  it('auto-rejects ambiguous approval intent using the original utterance', async () => {
    const harness = await createDesktopAppTestHarness();
    const executeToolSpy = jest.spyOn(harness.toolsProviderService, 'executeTool');
    const originalExecuteTool = harness.toolsProviderService.executeTool.bind(
      harness.toolsProviderService
    );
    executeToolSpy.mockImplementation(async (toolId: string, args: any, meta: any) => {
      if (
        toolId === 'p1_chat' &&
        args?.action === 'send_message' &&
        args?.agentId === APPROVAL_INTENT_CLASSIFIER_AGENT_ID
      ) {
        return {
          isError: false,
          content: [
            {
              type: 'text',
              text: '{"action":"unknown","confidence":"medium","reason":"Acknowledgement only"}',
            },
          ],
        } as any;
      }
      return originalExecuteTool(toolId as any, args, meta);
    });

    const pausedToolService = (harness.agentManagementService as any)
      .toolApprovalService as PausedToolService;
    (pausedToolService as any).stopStreamsForPendingApproval = jest.fn();

    pausedToolService.registerPendingApproval(
      buildPendingApproval({
        id: 'tool-exec-ambiguous-1',
        agentId,
        toolName: 'p1_custom',
        presentation: {
          resolvedToolId: 'p1_custom',
          displayName: 'Custom Tool',
          actionLabel: null,
          appIcon: null,
          appId: null,
        },
        arguments: {
          action: 'invoke',
          x_aglit_tool_name: 'custom_web_meshy_ai',
        },
        sessionId,
      })
    );

    const resolution = await harness.agentManagementService.resolvePendingApprovalFromUserMessage({
      sessionId,
      message: 'thank you',
    });

    expect(resolution.handled).toBe(true);
    expect(resolution.success).toBe(true);
    expect(resolution.action).toBe('reject');
    expect(resolution.reason).toBe('thank you');
    expect(pausedToolService.listPendingApprovalsForSession(sessionId)).toHaveLength(0);
    expect(container.resolve(PendingUserMessageService).consumeAll(sessionId)).toEqual([
      'thank you',
    ]);
  });

  it('keeps pending approval unresolved when unknown intent is ignored', async () => {
    const harness = await createDesktopAppTestHarness();
    const executeToolSpy = jest.spyOn(harness.toolsProviderService, 'executeTool');
    const originalExecuteTool = harness.toolsProviderService.executeTool.bind(
      harness.toolsProviderService
    );
    executeToolSpy.mockImplementation(async (toolId: string, args: any, meta: any) => {
      if (
        toolId === 'p1_chat' &&
        args?.action === 'send_message' &&
        args?.agentId === APPROVAL_INTENT_CLASSIFIER_AGENT_ID
      ) {
        return {
          isError: false,
          content: [
            {
              type: 'text',
              text: '{"action":"unknown","confidence":"medium","reason":"Acknowledgement only"}',
            },
          ],
        } as any;
      }
      return originalExecuteTool(toolId as any, args, meta);
    });

    const pausedToolService = (harness.agentManagementService as any)
      .toolApprovalService as PausedToolService;
    (pausedToolService as any).stopStreamsForPendingApproval = jest.fn();

    pausedToolService.registerPendingApproval(
      buildPendingApproval({
        id: 'tool-exec-ambiguous-ignored-1',
        agentId,
        toolName: 'p1_custom',
        presentation: {
          resolvedToolId: 'p1_custom',
          displayName: 'Custom Tool',
          actionLabel: null,
          appIcon: null,
          appId: null,
        },
        arguments: {
          action: 'invoke',
          x_aglit_tool_name: 'custom_web_meshy_ai',
        },
        sessionId,
      })
    );

    const resolution = await harness.agentManagementService.resolvePendingApprovalFromUserMessage({
      sessionId,
      message: 'thank you',
      unknownIntentBehavior: 'ignore',
    });

    expect(resolution.handled).toBe(false);
    expect(resolution.success).toBe(false);
    expect(pausedToolService.listPendingApprovalsForSession(sessionId)).toHaveLength(1);
    expect(container.resolve(PendingUserMessageService).consumeAll(sessionId)).toEqual([]);
  });

  it('does not classify an ordinary text follow-up as an approval rejection', async () => {
    const harness = await createDesktopAppTestHarness();
    const pausedToolService = (harness.agentManagementService as any)
      .toolApprovalService as PausedToolService;
    (pausedToolService as any).stopStreamsForPendingApproval = jest.fn();

    pausedToolService.registerPendingApproval(
      buildPendingApproval({
        id: 'tool-exec-text-follow-up-1',
        agentId,
        toolName: 'p1_terminal',
        presentation: {
          resolvedToolId: 'p1_terminal',
          displayName: 'Terminal',
          actionLabel: null,
          appIcon: null,
          appId: null,
        },
        arguments: { action: 'type' },
        sessionId,
      })
    );

    const resolution = await harness.agentManagementService.resolvePendingApprovalFromUserMessage({
      sessionId,
      message: 'Continue from the completed archive and restore both Windows devices.',
      unknownIntentBehavior: 'ignore',
      explicitIntentOnly: true,
    });

    expect(resolution).toEqual({ handled: false, success: false });
    expect(pausedToolService.listPendingApprovalsForSession(sessionId)).toHaveLength(1);
  });

  it('preserves a pending credential approval when a manager follow-up is not an explicit reject', async () => {
    const harness = await createDesktopAppTestHarness();
    const executeToolSpy = jest.spyOn(harness.toolsProviderService, 'executeTool');
    const pausedToolService = (harness.agentManagementService as any)
      .toolApprovalService as PausedToolService;
    (pausedToolService as any).stopStreamsForPendingApproval = jest.fn();

    pausedToolService.registerPendingApproval(
      buildPendingApproval({
        id: 'tool-exec-passwords-follow-up-1',
        agentId,
        toolName: 'p1_passwords',
        presentation: {
          resolvedToolId: 'p1_passwords',
          displayName: 'Passwords',
          actionLabel: null,
          appIcon: null,
          appId: null,
        },
        arguments: { action: 'get' },
        sessionId,
      })
    );

    const followUp =
      'Continue the existing recovery. Restore the authorized credential session and keep this task open.';
    const resolution = await harness.agentManagementService.resolvePendingApprovalFromUserMessage({
      sessionId,
      message: followUp,
      unknownIntentBehavior: 'ignore',
      explicitIntentOnly: true,
    });

    expect(resolution).toEqual({ handled: false, success: false });
    expect(pausedToolService.listPendingApprovalsForSession(sessionId)).toHaveLength(1);
    expect(pausedToolService.getPendingApproval('tool-exec-passwords-follow-up-1')?.status).toBe(
      'pending'
    );
    expect(executeToolSpy).not.toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agentId: APPROVAL_INTENT_CLASSIFIER_AGENT_ID,
      }),
      expect.anything()
    );
    expect(container.resolve(PendingUserMessageService).consumeAll(sessionId)).toEqual([]);
  });
});
