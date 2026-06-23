/// <reference types="jest" />
import 'reflect-metadata';
/**
 * pending-user-message-service.test.ts
 *
 * Unit tests for waiter lifecycle behavior.
 */

import { PendingUserMessageService } from './pending-user-message-service';

describe('PendingUserMessageService', () => {
  afterEach(() => {
    new PendingUserMessageService().clearAll();
  });

  it('ensureWaiter registers and clears after timeout', async () => {
    const service = new PendingUserMessageService();
    const sessionId = 'pending-waiter-test';

    service.ensureWaiter(sessionId, 20);
    expect(service.hasWaiter(sessionId)).toBe(true);

    await new Promise(resolve => setTimeout(resolve, 40));
    expect(service.hasWaiter(sessionId)).toBe(false);
  });

  it('dedupes repeated pending messages before injecting them into a tool result', () => {
    const service = new PendingUserMessageService();
    const sessionId = 'pending-duplicate-test';

    service.queue(sessionId, 'Repeat me');
    service.queue(sessionId, '  Repeat   me  ');
    service.queue(sessionId, 'Next message');

    expect(service.consumeAll(sessionId)).toEqual(['Repeat me', 'Next message']);
    expect(service.consumeAll(sessionId)).toEqual([]);
  });
});
