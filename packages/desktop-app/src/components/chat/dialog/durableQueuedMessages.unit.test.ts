/** @jest-environment jsdom */

import {
  getPersistedQueuedMessages,
  persistQueuedMessage,
  removePersistedQueuedMessage,
} from './durableQueuedMessages';

beforeEach(() => window.localStorage.clear());

it('keeps an unacknowledged follow-up across a page reload and removes it after acknowledgement', () => {
  persistQueuedMessage({
    sessionId: 'session-1',
    agentId: 'agent-1',
    clientMessageId: 'message-1',
    message: 'do not swallow this',
    createdAt: 1,
  });
  expect(getPersistedQueuedMessages('session-1')).toEqual([
    expect.objectContaining({ clientMessageId: 'message-1', message: 'do not swallow this' }),
  ]);
  removePersistedQueuedMessage('message-1');
  expect(getPersistedQueuedMessages('session-1')).toEqual([]);
});
