/// <reference types="jest" />
import 'reflect-metadata';
/**
 * pending-user-message-service.test.ts
 *
 * Unit tests for waiter lifecycle behavior.
 */

import {
  PendingUserMessageService,
  unwrapInternalFollowUpEnvelope,
} from './pending-user-message-service';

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

  it('does not redeliver a completed client message retry', () => {
    const service = new PendingUserMessageService();
    const sessionId = 'pending-delivered-retry-test';

    service.queue(sessionId, 'Handle this once', { idempotencyKey: 'client-message-1' });
    expect(service.consumeAll(sessionId)).toEqual(['Handle this once']);

    service.queue(sessionId, 'Handle this once', { idempotencyKey: 'client-message-1' });
    expect(service.consumeAll(sessionId)).toEqual([]);
  });

  it('allows intentionally repeated text with a new client message id', () => {
    const service = new PendingUserMessageService();
    const sessionId = 'pending-intentional-repeat-test';

    service.queue(sessionId, 'Yes', { idempotencyKey: 'client-message-1' });
    expect(service.consumeAll(sessionId)).toEqual(['Yes']);

    service.queue(sessionId, 'Yes', { idempotencyKey: 'client-message-2' });
    expect(service.consumeAll(sessionId)).toEqual(['Yes']);
  });

  it('treats a retry of a message delivered to a waiter as already handled', async () => {
    const service = new PendingUserMessageService();
    const sessionId = 'pending-waiter-retry-test';
    const waiting = service.waitForMessage(sessionId, 100);

    expect(
      service.tryDeliverToWaiter(sessionId, 'Only once', {
        idempotencyKey: 'client-message-1',
      })
    ).toBe(true);
    await expect(waiting).resolves.toBe('Only once');

    expect(
      service.tryDeliverToWaiter(sessionId, 'Only once', {
        idempotencyKey: 'client-message-1',
      })
    ).toBe(true);
    expect(service.consumeAll(sessionId)).toEqual([]);
  });

  it('unwraps only the outer internal follow-up envelope', () => {
    const userMessage =
      'I saw "[INSTRUCTIONS] quoted text\n\n[USER MESSAGE] keep this quoted marker" in chat.';
    const wrapped = [
      "[INSTRUCTIONS] A pending tool request was declined. Continue with the user's latest direction and do not retry the declined tool unless they ask.",
      '',
      `[USER MESSAGE] ${userMessage}`,
    ].join('\n');

    expect(unwrapInternalFollowUpEnvelope(wrapped)).toBe(userMessage);
    expect(unwrapInternalFollowUpEnvelope(userMessage)).toBe(userMessage);
  });
});
