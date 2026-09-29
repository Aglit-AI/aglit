/// <reference types="jest" />
import 'reflect-metadata';
import { container } from 'tsyringe';

import { PendingUserMessageService } from '../chat/pending-user-message-service';
import type { Trigger } from './trigger';
import { waitForTrigger } from './wait-for-trigger';

it('waits on a custom Trigger implementation', async () => {
  const pending = container.resolve(PendingUserMessageService);
  const wait = jest.spyOn(pending, 'waitForMessage').mockResolvedValue(null);
  let checks = 0;
  const trigger: Trigger = {
    check: async () => ({ triggered: ++checks === 2, status: 'ready' }),
  };
  try {
    const result = await waitForTrigger(trigger, {
      sessionId: 'custom-trigger',
      timeoutSeconds: 1,
    });
    expect(result).toMatchObject({ kind: 'triggered', state: { status: 'ready' } });
    expect(checks).toBe(2);
  } finally {
    wait.mockRestore();
  }
});
