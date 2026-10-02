import 'reflect-metadata';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PushNotificationService } from './push-notification-service';

const testStorageRoots: string[] = [];

afterEach(() => {
  for (const root of testStorageRoots.splice(0)) {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

const createService = () => {
  const values = new Map<string, unknown>();
  const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-push-task-update-'));
  testStorageRoots.push(storageRoot);
  const service = new PushNotificationService({
    get: async (_namespace: string, key: string) => values.get(key) ?? null,
    put: async (_namespace: string, key: string, value: unknown) => {
      values.set(key, value);
    },
    delete: async (_namespace: string, key: string) => {
      values.delete(key);
    },
    getFullFilePath: (segments: string[]) => {
      const filePath = path.join(storageRoot, ...segments);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      return filePath;
    },
  } as any);
  const calls: unknown[][] = [];
  (service as any).sendToUser = async (...args: unknown[]) => {
    calls.push(args);
    return [];
  };
  return { service, calls };
};

test('task created notifications preserve scoped visual context', async () => {
  const { service, calls } = createService();
  const imageUrl = '/session-assets/aglit-agle-agent/session-1/task-images/context.png';
  await service.sendTaskCreatedNotification('token', 'aglit-agle-agent', 'task-1', {
    agentName: 'Agle',
    taskName: 'Fix task image context',
    sessionId: 'session-1',
    imageUrl,
  });

  expect(calls).toHaveLength(1);
  const payload = calls[0]?.[1] as any;
  const sensitivePayload = calls[0]?.[2] as any;
  expect(payload.imageUrl).toBe(imageUrl);
  expect(payload.data.proofImageUrl).toBe(imageUrl);
  expect(sensitivePayload.proofImageUrl).toBe(imageUrl);
});

test('task updates preserve rich proof and exact scoped chat deep link', async () => {
  const { service, calls } = createService();
  await service.sendTaskUpdatedNotification('token', 'aglit-agle-agent', 'task-1', {
    agentName: 'Agle',
    taskName: 'Verify rich mobile notifications',
    ticketId: 'AGLE-900',
    status: 'active',
    deviceId: 'device-1',
    workspaceId: 'workspace-1',
    sessionId: 'session-1',
    imageUrl: '/session-assets/aglit-agle-agent/session-1/proofs/frame.png',
  });

  expect(calls).toHaveLength(1);
  const payload = calls[0]?.[1] as any;
  const sensitivePayload = calls[0]?.[2] as any;
  const expectedDeepLink =
    'aglit-ai://employees/device-1/chats/session-1?taskId=task-1&ticketId=AGLE-900';
  expect(payload.type).toBe('task_updated');
  expect(payload.title).toBe('Verify rich mobile notifications');
  expect(payload.body).toBe('Agle updated this task');
  expect(payload.imageUrl).toBe('/session-assets/aglit-agle-agent/session-1/proofs/frame.png');
  expect(payload.data.deepLink).toBe(expectedDeepLink);
  expect(sensitivePayload.deepLink).toBe(expectedDeepLink);
  expect(sensitivePayload.proofImageUrl).toBe(payload.imageUrl);
  expect(expectedDeepLink).not.toMatch(/agentId=/);
});

test('completed task metadata is silent without a respond-to-user message', async () => {
  const { service, calls } = createService();
  await service.sendTaskUpdatedNotification('token', 'aglit-agle-agent', 'task-1', {
    agentName: 'Agle',
    taskName: 'Handoff',
    ticketId: 'AGLE-900',
    status: 'completed',
  });

  expect(calls).toHaveLength(0);
});

test('recurring completed tasks use the recurring icon and respond-to-user body', async () => {
  const { service, calls } = createService();
  await service.sendTaskUpdatedNotification('token', 'aglit-agle-agent', 'task-1', {
    agentName: 'Agle',
    taskName: 'Daily handoff',
    ticketId: 'AGLE-901',
    status: 'completed',
    isRecurring: true,
    finalMessage: 'The daily handoff is ready for review.',
    imageUrl: '/session-assets/aglit-agle-agent/session-1/proofs/frame.png',
  });

  const payload = calls[0]?.[1] as any;
  expect(payload.title).toBe('🔁 Agle finished task (AGLE-901)');
  expect(payload.body).toBe('The daily handoff is ready for review.');
  expect(payload.imageUrl).toBe('/session-assets/aglit-agle-agent/session-1/proofs/frame.png');
});

test('todo completion uses the compact task id title and explains the finished step', async () => {
  const { service, calls } = createService();
  await service.sendTodoCompletedNotification('token', 'aglit-agle-agent', 'session-1', {
    agentName: 'Agle',
    todoContent: 'Verify approval on the physical iPhone',
    completionSummary: 'Verified approval on the physical iPhone.',
    taskTicketId: 'AGLE-902',
    taskName: 'Fix physical iPhone approval flow',
    imageUrl: '/session-assets/aglit-agle-agent/session-1/proofs/frame.png',
  });

  const payload = calls[0]?.[1] as any;
  expect(payload.title).toBe('✅ Agle finished todo (AGLE-902)');
  expect(payload.body).toBe(
    'Verify approval on the physical iPhone: Verified approval on the physical iPhone.'
  );
  expect(payload.imageUrl).toBe('/session-assets/aglit-agle-agent/session-1/proofs/frame.png');
});

test('approval notifications preserve exact remote session scope', async () => {
  const { service, calls } = createService();
  await service.sendToolApprovalNotification('token', 'aglit-agle-agent', 'session-1', 'tool-1', {
    deviceId: 'device-1',
    workspaceId: 'workspace-1',
  });

  const payload = calls[0]?.[1] as any;
  const sensitivePayload = calls[0]?.[2] as any;
  const expectedDeepLink = 'aglit-ai://employees/device-1/chats/session-1';
  expect(payload.data.deepLink).toBe(expectedDeepLink);
  expect(sensitivePayload.deepLink).toBe(expectedDeepLink);
});

test.each(['task', 'session'])(
  'delivers a nonvisual %s completion with its scoped final response',
  async kind => {
    const { service, calls } = createService();
    const finalMessage =
      'Reviewed the delivered patch and recorded the remaining acceptance dependency.';
    if (kind === 'task') {
      await service.sendTaskUpdatedNotification('token', 'aglit-mike-agent', 'task-1', {
        taskName: 'Review delivered patch',
        status: 'completed',
        ticketId: 'AGLI-100',
        sessionId: 'session-1',
        finalMessage,
      });
    } else {
      await service.sendSessionCompletedNotification('token', 'aglit-mike-agent', 'session-1', {
        taskName: 'Review delivered patch',
        taskTicketId: 'AGLI-100',
        finalMessage,
        allowedNotificationRecipientEmails: ['owner@example.com'],
      });
    }
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toMatchObject({ body: finalMessage, data: { sessionId: 'session-1' } });
    expect((calls[0][1] as any).imageUrl).toBeUndefined();
  }
);

test.each([true, false])(
  'deduplicates retries while preserving distinct recurring results: recurring=%j',
  async isRecurring => {
    const { service } = createService();
    const send = jest.fn().mockResolvedValue([{ success: true }]);
    (service as any).sendToUser = send;
    for (const finalMessage of [
      'Reviewed the pending repair.',
      'Reviewed the pending repair.',
      'Verified the repair is deployed.',
    ]) {
      await service.sendSessionCompletedNotification(
        'token',
        'aglit-mike-agent',
        'same-standup-chat',
        {
          taskName: 'Standup',
          taskTicketId: 'AGLI-100',
          isRecurring,
          finalMessage,
          allowedNotificationRecipientEmails: ['owner@example.com'],
        }
      );
    }
    expect(send).toHaveBeenCalledTimes(isRecurring ? 2 : 1);
  }
);
