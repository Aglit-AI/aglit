'use strict';

// Share ordering rules across the parent and SQLite workers. Parent-side barriers
// must reserve request order before asynchronous reader startup or writer waits.
module.exports = function classifyStorageRequest(message) {
  const read =
    // Task-list rebuilds only a connection-local TEMP snapshot, never durable data.
    ['get', 'list', 'list-latest-group', 'entries', 'health', 'task-list', 'task-discovery', 'pending-requests', 'task-capacity',
      'task-board', 'get-readonly', 'entries-readonly'].includes(message.operation) ||
    (message.operation === 'task-runtime' &&
      ['ticket.state', 'lease.available', 'follow-up.list', 'follow-up.list-failed-turn-retries', 'session.lifecycle.failedTurnScopes', 'run.get', 'run.read-admission-fence', 'run.list',
        'run.list-recovery', 'run.list-capacity', 'run.list-active', 'run.list-paused-waits',
        'run.get-latest-summaries', 'run.list-summaries', 'run.get-execution', 'run.get-active-session', 'run.get-resumable-session',
        'run.get-active-task', 'run.get-prerequisite-state', 'run.list-owned-providers',
        'event.get', 'event.list-recent', 'chat.project.unbound', 'chat.project.active'].includes(message.action)) ||
    (message.operation === 'email-routing' &&
      ['cursor', 'thread', 'reply', 'plans'].includes(message.action));
  const cursorWrite =
    message.operation === 'task-runtime' && message.action === 'task.advance-next-run';
  const scope = cursorWrite
    ? JSON.stringify(['storage', message.payload?.namespace || ''])
    : JSON.stringify([
        ['health', 'task-runtime', 'task-list'].includes(message.operation)
          ? message.operation
          : 'storage',
        message.namespace || '',
      ]);
  return { read, scope };
};
