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
import { PendingUserMessageService } from '../chat/pending-user-message-service';
import { PausedToolService } from './paused-tool-service';

describe('AgentManagementService - rejection reason plumbing', () => {
  const sessionId = 'test-session-reject-reason';
  const agentId = 'root-agent';

  beforeEach(() => {
    container.resolve(PendingUserMessageService).clearAll();
  });

  afterEach(() => {
    container.resolve(PendingUserMessageService).clearAll();
  });

  it('queues non-approval user messages as rejection reason exactly once', async () => {
    const harness = await createDesktopAppTestHarness();
    const pausedToolService = (harness.agentManagementService as any)
      .toolApprovalService as PausedToolService;
    (pausedToolService as any).stopStreamsForPendingApproval = jest.fn();

    pausedToolService.registerPendingApproval({
      id: 'tool-exec-reject-1',
      agentId,
      toolName: 'p1_custom',
      resolvedToolId: 'p1_custom',
      arguments: {
        action: 'execute',
        toolName: 'custom_meshy_ai',
      },
      sessionId,
      requestedAt: new Date().toISOString(),
      status: 'pending',
    });

    const rejectionReason = 'Use meshy instead.';
    const resolution = await harness.agentManagementService.resolvePendingApprovalFromUserMessage({
      sessionId,
      message: rejectionReason,
    });

    expect(resolution.handled).toBe(true);
    expect(resolution.success).toBe(true);
    expect(resolution.action).toBe('reject');
    expect(resolution.reason).toBe(rejectionReason);

    const pendingUserMessageService = container.resolve(PendingUserMessageService);
    const queuedMessages = pendingUserMessageService.consumeAll(sessionId);
    expect(queuedMessages).toEqual([rejectionReason]);
    expect(pendingUserMessageService.consumePending(sessionId)).toBeNull();
  });

  it('does not queue rejection reason when user explicitly approves', async () => {
    const harness = await createDesktopAppTestHarness();
    const pausedToolService = (harness.agentManagementService as any)
      .toolApprovalService as PausedToolService;
    (pausedToolService as any).stopStreamsForPendingApproval = jest.fn();

    pausedToolService.registerPendingApproval({
      id: 'tool-exec-approve-1',
      agentId,
      toolName: 'p1_system',
      resolvedToolId: 'p1_system',
      arguments: {
        action: 'wait',
      },
      sessionId,
      requestedAt: new Date().toISOString(),
      status: 'pending',
    });

    const resolution = await harness.agentManagementService.resolvePendingApprovalFromUserMessage({
      sessionId,
      message: 'approve',
    });

    expect(resolution.handled).toBe(true);
    expect(resolution.action).toBe('approve');

    const queuedMessages = container.resolve(PendingUserMessageService).consumeAll(sessionId);
    expect(queuedMessages).toEqual([]);
  });
});
