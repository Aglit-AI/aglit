'use strict';

// Share ordering rules across the parent and SQLite workers. Parent-side barriers
// must reserve request order before asynchronous reader startup or writer waits.
module.exports = function classifyStorageRequest(message) {
  const read =
    // Task-list rebuilds only a connection-local TEMP snapshot, never durable data.
    ['get', 'list', 'entries', 'health', 'task-list', 'task-discovery', 'pending-requests', 'task-capacity',
      'task-board', 'get-readonly', 'entries-readonly'].includes(message.operation) ||
    (message.operation === 'task-runtime' &&
      ['ticket.state', 'lease.available', 'follow-up.list', 'run.get', 'run.list',
        'run.list-recovery', 'run.list-capacity', 'run.list-active',
        'run.get-latest-summaries', 'run.list-summaries', 'run.get-execution', 'run.get-active-session', 'run.get-resumable-session',
        'run.get-active-task', 'run.list-owned-providers',
        'event.get', 'event.list-recent'].includes(message.action)) ||
    (message.operation === 'email-routing' &&
      ['cursor', 'thread', 'reply', 'plans'].includes(message.action));
  const cursorWrite =
    message.operation === 'task-runtime' && ['task.advance-next-run', 'task.accept-aide'].includes(message.action);
  const scope = cursorWrite
    ? JSON.stringify(['storage', message.payload?.namespace || ''])
    : JSON.stringify([
        ['health', 'task-runtime', 'task-list'].includes(message.operation)
          ? message.operation
          : 'storage',
        message.namespace || '',
      ]);
  return { read, scope, additionalScopes: message.operation === 'task-runtime' && message.action === 'task.accept-aide'
    ? [JSON.stringify(['task-runtime', ''])] : [] };
};
