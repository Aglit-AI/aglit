/// <reference types="jest" />
import 'reflect-metadata';
import { PushNotificationService } from './push-notification-service';

describe('notification action credentials', () => {
  it('scopes actions and returns the original result for retries', async () => {
    const records = new Map<string, unknown>();
    const storage = {
      put: jest.fn(async (namespace: string, key: string, value: unknown) => {
        records.set(`${namespace}:${key}`, JSON.parse(JSON.stringify(value)));
      }),
      get: jest.fn(async (namespace: string, key: string) => records.get(`${namespace}:${key}`)),
    };
    const service = new PushNotificationService(storage as any);
    const credential = await service.issueNotificationActionCredential(['add_todo'], {
      agentId: 'agent-1',
      sessionId: 'session-1',
      taskId: 'task-1',
    });
    const executor = jest.fn(async scope => ({ success: true, sessionId: scope.sessionId }));

    const first = await service.executeNotificationAction(
      credential.token,
      'add_todo',
      credential.idempotencyKey,
      executor
    );
    const retry = await service.executeNotificationAction(
      credential.token,
      'add_todo',
      credential.idempotencyKey,
      executor
    );

    expect(first.idempotent).toBe(false);
    expect(retry).toEqual({ result: first.result, idempotent: true });
    expect(executor).toHaveBeenCalledTimes(1);
    await expect(
      service.executeNotificationAction(
        credential.token,
        'reopen_todo',
        credential.idempotencyKey,
        executor
      )
    ).rejects.toThrow('outside credential scope');
  });
});
