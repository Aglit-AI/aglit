/// <reference types="jest" />
/** @jest-environment node */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import 'reflect-metadata';

import { createDesktopAppTestHarness } from '../../testing/ipc-test-harness';

if (!(globalThis as any).ReadableStream) {
  (globalThis as any).ReadableStream = ReadableStream;
}
if (!(globalThis as any).MessagePort) {
  (globalThis as any).MessagePort = MessagePort;
}
if (!(globalThis as any).MessageChannel) {
  (globalThis as any).MessageChannel = MessageChannel;
}

jest.mock(
  './todo-notification-summary-image',
  () => ({
    renderTodoNotificationSummaryImage: jest
      .fn()
      .mockResolvedValue('/session-assets/agent/existing-chat/notification-images/summary.png'),
  }),
  { virtual: true }
);

describe('todo completion notification ownership', () => {
  it.each([
    {},
    { taskTicketId: 'AGLI-100', taskName: 'Delivery' },
    { taskTicketId: 'AGLI-100', taskName: 'Delivery', assignedAgentId: 'parent-manager' },
  ])('delivers a completed todo with optional task context %j', async taskContext => {
    const { agentManagementService } = await createDesktopAppTestHarness();
    const service = agentManagementService as any;
    service.getCurrentUserAccessToken = jest.fn().mockResolvedValue('authenticated-token');
    service.resolveNotificationTaskContext = jest.fn().mockResolvedValue(taskContext);
    service.resolveNotificationSessionOwner = jest
      .fn()
      .mockReturnValue({ agentId: 'aglit-mike-agent' });
    service.resolveNotificationRecipientEmails = jest.fn().mockResolvedValue(['owner@example.com']);
    service.resolveNotificationAgentName = jest.fn().mockResolvedValue('Mike');
    service.resolveNotificationSessionScope = jest
      .fn()
      .mockReturnValue({ deviceId: 'mike-device', workspaceId: 'team' });
    const send = jest.fn().mockResolvedValue([{ success: true }]);
    service.pushNotificationService = { sendTodoCompletedNotification: send };
    await service.sendTodoCompletedPushNotification(
      'aglit-mike-agent',
      'Mike',
      'existing-chat',
      'todo-1',
      'Verify delivery',
      'Validated the deployed behavior',
      '/session-assets/aglit-mike-agent/existing-chat/proof.png',
      { toolExecutionId: 'terminal-execution-1', toolName: 'p1_terminal' }
    );
    expect(send).toHaveBeenCalledWith(
      'authenticated-token',
      'aglit-mike-agent',
      'existing-chat',
      expect.objectContaining({
        todoId: 'todo-1',
        toolExecutionId: 'terminal-execution-1',
        toolName: 'p1_terminal',
        todoContent: 'Verify delivery',
        imageUrl: '/session-assets/aglit-mike-agent/existing-chat/proof.png',
        allowedNotificationRecipientEmails: ['owner@example.com'],
        deviceId: 'mike-device',
        workspaceId: 'team',
        taskTicketId: taskContext.taskTicketId,
      })
    );
  });

  it('sends no synthetic text image when a completion has no evidence thumbnail', async () => {
    const { agentManagementService } = await createDesktopAppTestHarness();
    const service = agentManagementService as any;
    service.getCurrentUserAccessToken = jest.fn().mockResolvedValue('authenticated-token');
    service.resolveNotificationTaskContext = jest.fn().mockResolvedValue({});
    service.resolveNotificationSessionOwner = jest.fn().mockReturnValue({ agentId: 'agent' });
    service.resolveNotificationRecipientEmails = jest.fn().mockResolvedValue(['owner@example.com']);
    service.resolveNotificationAgentName = jest.fn().mockResolvedValue('Agent');
    service.resolveNotificationSessionScope = jest.fn().mockReturnValue({});
    const send = jest.fn().mockResolvedValue([{ success: true }]);
    service.pushNotificationService = { sendTodoCompletedNotification: send };

    await service.sendTodoCompletedPushNotification(
      'agent',
      'Agent',
      'existing-chat',
      'todo-2',
      'Review artifact',
      'Done'
    );

    expect(send.mock.calls[0][3].imageUrl).toBeUndefined();
    expect(
      require('./todo-notification-summary-image').renderTodoNotificationSummaryImage
    ).not.toHaveBeenCalled();
  });
});

describe('nonvisual task completion notification', () => {
  it.each(['Reviewed and delivered the source patch.', '   '])(
    'requires a final response but no screenshot: %j',
    async finalMessage => {
      const { agentManagementService } = await createDesktopAppTestHarness();
      const service = agentManagementService as any;
      service.getCurrentUserAccessToken = jest.fn().mockResolvedValue('authenticated-token');
      service.resolveNotificationTaskContext = jest.fn().mockResolvedValue({
        taskId: 'task-1',
        taskTicketId: 'AGLI-100',
        taskName: 'Review patch',
      });
      service.resolveNotificationSessionOwner = jest.fn().mockReturnValue({ agentId: 'agent' });
      service.resolveNotificationRecipientEmails = jest
        .fn()
        .mockResolvedValue(['owner@example.com']);
      service.resolveNotificationAgentName = jest.fn().mockResolvedValue('Agent');
      service.resolveNotificationSessionScope = jest.fn().mockReturnValue({ workspaceId: 'team' });
      const send = jest.fn().mockResolvedValue([{ success: true }]);
      service.pushNotificationService = { sendSessionCompletedNotification: send };
      await service.sendSessionCompletedPushNotification(
        'agent',
        'Agent',
        'existing-chat',
        finalMessage,
        'Review patch'
      );
      expect(send).toHaveBeenCalledTimes(finalMessage.trim() ? 1 : 0);
      if (finalMessage.trim()) {
        expect(send).toHaveBeenCalledWith(
          'authenticated-token',
          'agent',
          'existing-chat',
          expect.objectContaining({
            finalMessage,
            imageUrl: undefined,
            allowedNotificationRecipientEmails: ['owner@example.com'],
            taskTicketId: 'AGLI-100',
            workspaceId: 'team',
          })
        );
      }
    }
  );
});
