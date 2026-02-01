/// <reference types="jest" />
/**
 * pending-user-message-service.test.ts
 *
 * Unit tests for waiter lifecycle behavior.
 */

import { PendingUserMessageService } from './pending-user-message-service';

describe('PendingUserMessageService', () => {
  it('ensureWaiter registers and clears after timeout', async () => {
    const service = new PendingUserMessageService();
    const sessionId = 'pending-waiter-test';

    service.ensureWaiter(sessionId, 20);
    expect(service.hasWaiter(sessionId)).toBe(true);

    await new Promise(resolve => setTimeout(resolve, 40));
    expect(service.hasWaiter(sessionId)).toBe(false);
  });
});
