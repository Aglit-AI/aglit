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
import type { PendingApprovalEntry } from './paused-tool-service';
import { TaskService } from '../task/task-service';
import { isSuccessfulFinalizationToolResult } from './agent-management-service';

describe('finalization tool result classification', () => {
  it('rejects sanitized backend tool errors', () => {
    expect(
      isSuccessfulFinalizationToolResult({
        isError: false,
        _meta: { agentToolError: true, error: 'missing required proof' },
      })
    ).toBe(false);
    expect(isSuccessfulFinalizationToolResult({ isError: false, _meta: {} })).toBe(true);
  });
});

describe('AgentManagementService approval resume handling', () => {
  const originalDisableTaskResumption = process.env.AGLIT_DISABLE_TASK_RESUMPTION;

  afterEach(() => {
    if (originalDisableTaskResumption === undefined) {
      delete process.env.AGLIT_DISABLE_TASK_RESUMPTION;
    } else {
      process.env.AGLIT_DISABLE_TASK_RESUMPTION = originalDisableTaskResumption;
    }
    jest.restoreAllMocks();
  });

  it('fails closed when durable approval state is missing', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    await expect(
      service.approvePendingTool('root-agent', 'missing-approval', {
        toolName: 'p1_terminal',
        arguments: {
          action: 'type',
          command: 'rm -f /tmp/aglit-approval-context-never-exists',
        },
        sessionId: 'task-missing-approval',
      })
    ).rejects.toThrow('Pending approval entry not found');
  });

  it("fails closed without consuming another agent's pending approval", async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const pendingEntry: PendingApprovalEntry = {
      id: 'approval-agent-mismatch',
      agentId: 'root-agent',
      toolName: 'p1_memory',
      presentation: {
        resolvedToolId: 'p1_memory',
        displayName: 'Memory',
      },
      arguments: {
        action: 'search',
        query: 'approval ownership',
      },
      sessionId: 'task-approval-agent-mismatch',
      sessionPath: '/tmp/task-approval-agent-mismatch',
      requestedAt: new Date().toISOString(),
      status: 'pending',
    };
    service.toolApprovalService.registerPendingApproval(pendingEntry);

    await expect(service.approvePendingTool('different-agent', pendingEntry.id)).rejects.toThrow(
      'Pending approval agent mismatch'
    );

    expect(service.toolApprovalService.getPendingApproval(pendingEntry.id)).toMatchObject({
      id: pendingEntry.id,
      agentId: pendingEntry.agentId,
      status: 'pending',
    });
  });

  it('resumes approved background tool executions when no live SSE response exists', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const triggerSessionResumeSpy = jest
      .spyOn(service, 'triggerSessionResume')
      .mockResolvedValue(undefined);
    jest.spyOn(service, 'isSessionProviderActive').mockReturnValue(true);
    jest.spyOn(service, 'logToolExecution').mockResolvedValue(undefined);

    const pendingEntry: PendingApprovalEntry = {
      id: 'approval-resume-no-sse',
      agentId: 'root-agent',
      toolName: 'p1_memory',
      presentation: {
        resolvedToolId: 'p1_memory',
        displayName: 'Memory',
      },
      arguments: {
        action: 'search',
        query: 'gmail approval resume',
      },
      sessionId: 'task-approval-resume-test',
      sessionPath: '/tmp/task-approval-resume-test',
      requestedAt: new Date().toISOString(),
      status: 'pending',
      message: 'Reading the workspace after approval',
    };

    service.toolApprovalService.registerPendingApproval(pendingEntry);

    const result = await service.approvePendingTool('root-agent', pendingEntry.id);

    expect(result.content?.[0]?.type).toBe('text');
    expect(result.content?.[0]?.text).toContain('Tool execution started in background');

    await new Promise(resolve => setTimeout(resolve, 25));

    expect(triggerSessionResumeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'root-agent',
        sessionId: pendingEntry.sessionId,
        sessionPath: pendingEntry.sessionPath,
        toolName: 'p1_memory',
      })
    );
  });

  it('reactivates the linked task when a pending tool approval is resolved', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const taskService = new TaskService(harness.storage as any);
    const applyLifecycleSpy = jest
      .spyOn(taskService, 'applyChatSessionTaskLifecycleEvent')
      .mockResolvedValue(null);
    const originalResolve = container.resolve.bind(container);
    jest.spyOn(container, 'resolve').mockImplementation((token: any) => {
      if (token === TaskService) {
        return taskService;
      }
      return originalResolve(token);
    });
    jest.spyOn(service, 'isSessionProviderActive').mockReturnValue(true);
    jest.spyOn(service, 'logToolExecution').mockResolvedValue(undefined);
    jest.spyOn(service, 'triggerSessionResume').mockResolvedValue(undefined);

    const pendingEntry: PendingApprovalEntry = {
      id: 'approval-reactivates-task',
      agentId: 'root-agent',
      toolName: 'p1_memory',
      presentation: {
        resolvedToolId: 'p1_memory',
        displayName: 'Memory',
      },
      arguments: {
        action: 'search',
        query: 'task lifecycle approval',
      },
      sessionId: 'task-approval-lifecycle-test',
      sessionPath: '/tmp/task-approval-lifecycle-test',
      requestedAt: new Date().toISOString(),
      status: 'pending',
      message: 'Continue after approval',
    };
    service.toolApprovalService.registerPendingApproval(pendingEntry);

    await service.approvePendingTool('root-agent', pendingEntry.id);
    await new Promise(resolve => setTimeout(resolve, 25));

    expect(applyLifecycleSpy).toHaveBeenCalledWith(
      pendingEntry.sessionId,
      'user_message',
      'Tool approval resolved; task execution is continuing.'
    );
  });

  it('resolves an active manual input approval instead of reporting it already in progress', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    jest.spyOn(service, 'isToolExecutionActive').mockReturnValue(true);
    jest.spyOn(service.toolApprovalService, 'hasExecutionOwnerPoller').mockReturnValue(true);

    const pendingEntry: PendingApprovalEntry = {
      id: 'approval-active-manual-input',
      agentId: 'root-agent',
      toolName: 'p1_system',
      presentation: {
        resolvedToolId: 'p1_system',
        displayName: 'Wait for message',
      },
      arguments: {
        action: 'wait_for_message',
        actions: [{ id: 'leave_and_resume', label: 'Leave client, resume safely' }],
      },
      sessionId: 'task-active-manual-input',
      sessionPath: '/tmp/task-active-manual-input',
      requestedAt: new Date().toISOString(),
      status: 'pending',
      pausedType: 'manual',
      manualActions: [{ id: 'leave_and_resume', label: 'Leave client, resume safely' }],
    };
    service.toolApprovalService.registerPendingApproval(pendingEntry);

    const result = await service.approvePendingTool(
      'root-agent',
      pendingEntry.id,
      undefined,
      'leave_and_resume'
    );

    expect(result.content?.[0]?.type).toBe('text');
    expect(result.content?.[0]?.text).toContain('delegated to polling handler');
    expect(service.toolApprovalService.getPendingApproval(pendingEntry.id)).toBeUndefined();
  });

  it('resumes approved background tool executions when a stale SSE response exists but the provider is inactive', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const triggerSessionResumeSpy = jest
      .spyOn(service, 'triggerSessionResume')
      .mockResolvedValue(undefined);
    jest.spyOn(service, 'isSessionProviderActive').mockReturnValue(false);
    jest.spyOn(service, 'logToolExecution').mockResolvedValue(undefined);

    const pendingEntry: PendingApprovalEntry = {
      id: 'approval-resume-stale-sse',
      agentId: 'root-agent',
      toolName: 'p1_memory',
      presentation: {
        resolvedToolId: 'p1_memory',
        displayName: 'Memory',
      },
      arguments: {
        action: 'search',
        query: 'gmail stale sse resume',
      },
      sessionId: 'task-approval-resume-stale-sse',
      sessionPath: '/tmp/task-approval-resume-stale-sse',
      requestedAt: new Date().toISOString(),
      status: 'pending',
      message: 'Reading the workspace after approval with stale SSE',
    };

    service.toolApprovalService.registerPendingApproval(pendingEntry);

    const writes: string[] = [];
    const fakeResponse = {
      writableEnded: false,
      write: jest.fn((chunk: string) => {
        writes.push(chunk);
        return true;
      }),
      end: jest.fn(() => {
        fakeResponse.writableEnded = true;
      }),
    };
    service.sseResponseRegistry.set(pendingEntry.id, fakeResponse);

    const result = await service.approvePendingTool('root-agent', pendingEntry.id);

    expect(result.content?.[0]?.type).toBe('text');
    expect(result.content?.[0]?.text).toContain('Tool execution started in background');

    await new Promise(resolve => setTimeout(resolve, 25));

    expect(fakeResponse.write).toHaveBeenCalled();
    expect(writes.some(chunk => chunk.includes('"type":"tool_complete"'))).toBe(true);
    expect(triggerSessionResumeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'root-agent',
        sessionId: pendingEntry.sessionId,
        sessionPath: pendingEntry.sessionPath,
        toolName: 'p1_memory',
      })
    );
  });

  it('does not resume approved background tool executions when task resumption is disabled', async () => {
    process.env.AGLIT_DISABLE_TASK_RESUMPTION = '1';
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const triggerSessionResumeSpy = jest
      .spyOn(service, 'triggerSessionResume')
      .mockResolvedValue(undefined);
    jest.spyOn(service, 'isSessionProviderActive').mockReturnValue(false);
    jest.spyOn(service, 'logToolExecution').mockResolvedValue(undefined);

    const pendingEntry: PendingApprovalEntry = {
      id: 'approval-resume-disabled',
      agentId: 'root-agent',
      toolName: 'p1_memory',
      presentation: {
        resolvedToolId: 'p1_memory',
        displayName: 'Memory',
      },
      arguments: {
        action: 'search',
        query: 'disabled approval resume',
      },
      sessionId: 'task-approval-resume-disabled',
      sessionPath: '/tmp/task-approval-resume-disabled',
      requestedAt: new Date().toISOString(),
      status: 'pending',
      message: 'Reading the workspace after approval with resumption disabled',
    };

    service.toolApprovalService.registerPendingApproval(pendingEntry);

    const result = await service.approvePendingTool('root-agent', pendingEntry.id);

    expect(result.content?.[0]?.type).toBe('text');
    expect(result.content?.[0]?.text).toContain('Tool execution started in background');

    await new Promise(resolve => setTimeout(resolve, 25));

    expect(triggerSessionResumeSpy).not.toHaveBeenCalled();
  });

  it('does not send or retain missing-finalize auto-continue requests when disabled', async () => {
    process.env.AGLIT_DISABLE_TASK_RESUMPTION = '1';
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const sendSessionResumeRequestSpy = jest
      .spyOn(service, 'sendSessionResumeRequest')
      .mockResolvedValue(undefined);
    service.deferredAutoContinueRequests.set('missing-finalize-disabled', {
      agentId: 'root-agent',
      sessionId: 'missing-finalize-disabled',
      sessionPath: '/tmp/missing-finalize-disabled',
      resumeMessage: 'resume',
    });

    await service.autoContinueSessionAfterMissingFinalize({
      agentId: 'root-agent',
      sessionId: 'missing-finalize-disabled',
      sessionPath: '/tmp/missing-finalize-disabled',
      reason: 'provider exited',
    });

    expect(sendSessionResumeRequestSpy).not.toHaveBeenCalled();
    expect(service.deferredAutoContinueRequests.has('missing-finalize-disabled')).toBe(false);
  });

  it('uses the workspace primary assistant name only for primary notification agents', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    jest.spyOn(service, 'resolveNotificationSessionScope').mockReturnValue({
      workspaceId: 'aglit-workspace',
    });
    jest.spyOn(service, 'getManagedSnapshotSafely').mockResolvedValue({
      references: [
        {
          id: 'aglit-workspace',
          primaryAssistantAgentId: 'aglit-agle-agent',
          primaryAssistantName: 'Agle',
        },
      ],
      agents: [],
      tasks: [],
      customTools: [],
      skills: [],
      widgets: [],
      conflicts: [],
    });

    await expect(
      service.resolveNotificationAgentName('root-agent', 'Lucas', { sessionId: 'session-1' })
    ).resolves.toBe('Agle');
    await expect(
      service.resolveNotificationAgentName('aglit-agle-agent', 'Lucas', {
        workspaceId: 'aglit-workspace',
      })
    ).resolves.toBe('Agle');
    await expect(
      service.resolveNotificationAgentName('lucas-specialist', 'Lucas', {
        workspaceId: 'aglit-workspace',
      })
    ).resolves.toBe('Lucas');
    await expect(service.resolveNotificationAgentName('root-agent', 'Lucas')).resolves.toBe(
      'Lucas'
    );
  });

  it('uses the task workspace primary assistant for clarification notifications', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const sendTaskClarificationRequiredNotification = jest.fn().mockResolvedValue([]);
    service.setPushNotificationService({
      canUseManagedDeviceIdentity: () => true,
      sendTaskClarificationRequiredNotification,
    });
    jest.spyOn(service, 'getCurrentUserAccessToken').mockResolvedValue(null);
    jest.spyOn(service, 'resolveNotificationTaskContext').mockResolvedValue({
      taskId: 'task-1',
      taskName: 'Validate stream input',
      taskTicketId: 'AGLE-1802',
      workspaceId: 'aglit-workspace',
      assignedAgentId: 'root-agent',
    });
    jest.spyOn(service, 'resolveNotificationSessionOwner').mockReturnValue({
      agentId: 'root-agent',
      agentName: 'Lucas',
    });
    jest
      .spyOn(service, 'resolveNotificationRecipientEmails')
      .mockResolvedValue(['owner@example.com']);
    jest.spyOn(service, 'resolveNotificationSessionScope').mockReturnValue({
      workspaceId: 'aglit-workspace',
      deviceId: 'device-1',
    });
    jest.spyOn(service, 'getManagedSnapshotSafely').mockResolvedValue({
      references: [
        {
          id: 'aglit-workspace',
          primaryAssistantAgentId: 'aglit-agle-agent',
          primaryAssistantName: 'Agle',
        },
      ],
      agents: [],
      tasks: [],
      customTools: [],
      skills: [],
      widgets: [],
      conflicts: [],
    });

    await service.sendTaskClarificationRequiredPushNotification(
      'root-agent',
      'Lucas',
      'session-1',
      'Need input'
    );

    expect(sendTaskClarificationRequiredNotification).toHaveBeenCalledWith(
      null,
      'root-agent',
      'session-1',
      'Need input',
      expect.objectContaining({
        agentName: 'Agle',
        workspaceId: 'aglit-workspace',
        taskTicketId: 'AGLE-1802',
      })
    );
  });

  it('scopes delegated clarification notifications to the executing child agent', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const sendTaskClarificationRequiredNotification = jest.fn().mockResolvedValue([]);
    service.setPushNotificationService({
      canUseManagedDeviceIdentity: () => true,
      sendTaskClarificationRequiredNotification,
    });
    jest.spyOn(service, 'getCurrentUserAccessToken').mockResolvedValue(null);
    jest.spyOn(service, 'resolveNotificationTaskContext').mockResolvedValue({
      taskId: 'task-1',
      workspaceId: 'aglit-workspace',
      assignedAgentId: 'root-agent',
    });
    jest.spyOn(service, 'resolveNotificationSessionOwner').mockReturnValue({
      agentId: 'root-agent',
      agentName: 'Lucas',
    });
    const resolveNotificationRecipientEmails = jest
      .spyOn(service, 'resolveNotificationRecipientEmails')
      .mockResolvedValue(['owner@example.com']);
    const resolveNotificationSessionScope = jest
      .spyOn(service, 'resolveNotificationSessionScope')
      .mockReturnValue({
        workspaceId: 'aglit-workspace',
        deviceId: 'device-1',
      });
    jest.spyOn(service, 'getManagedSnapshotSafely').mockResolvedValue({
      references: [],
      agents: [],
      tasks: [],
      customTools: [],
      skills: [],
      widgets: [],
      conflicts: [],
    });

    await service.sendTaskClarificationRequiredPushNotification(
      'iris-accountant',
      'Iris',
      'delegated-session',
      'Need input'
    );

    expect(sendTaskClarificationRequiredNotification).toHaveBeenCalledWith(
      null,
      'iris-accountant',
      'delegated-session',
      'Need input',
      expect.objectContaining({ agentName: 'Iris' })
    );
    expect(resolveNotificationRecipientEmails).toHaveBeenCalledWith(
      'iris-accountant',
      'delegated-session'
    );
    expect(resolveNotificationSessionScope).toHaveBeenCalledWith(
      'iris-accountant',
      'delegated-session'
    );
  });
});
