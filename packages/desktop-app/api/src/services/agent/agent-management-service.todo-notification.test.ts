/// <reference types="jest" />
/** @jest-environment node */

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

import { createDesktopAppTestHarness } from '../../testing/ipc-test-harness';

describe('todo completion notification ownership', () => {
  it.each([{}, { taskTicketId: 'AGLI-100', taskName: 'Delivery' }])(
    'delivers a completed todo with optional task context %j',
    async taskContext => {
      const { agentManagementService } = await createDesktopAppTestHarness();
      const service = agentManagementService as any;
      service.getCurrentUserAccessToken = jest.fn().mockResolvedValue('authenticated-token');
      service.resolveNotificationTaskContext = jest.fn().mockResolvedValue(taskContext);
      service.resolveNotificationSessionOwner = jest
        .fn()
        .mockReturnValue({ agentId: 'aglit-mike-agent' });
      service.resolveNotificationRecipientEmails = jest
        .fn()
        .mockResolvedValue(['owner@example.com']);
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
        '/session-assets/aglit-mike-agent/existing-chat/proof.png'
      );
      expect(send).toHaveBeenCalledWith(
        'authenticated-token',
        'aglit-mike-agent',
        'existing-chat',
        expect.objectContaining({
          todoId: 'todo-1',
          todoContent: 'Verify delivery',
          allowedNotificationRecipientEmails: ['owner@example.com'],
          deviceId: 'mike-device',
          workspaceId: 'team',
          taskTicketId: taskContext.taskTicketId,
        })
      );
    }
  );
});
