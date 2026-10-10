'use strict';

// Explicitly enabled operation metadata only. Never log keys, values, SQL, errors or paths.
module.exports = function createStorageDiagnostics({
  enabled = process.env.AGLIT_STORAGE_DIAGNOSTICS === '1',
  now = () => require('node:perf_hooks').performance.now(),
  emit = event => console.warn('[SqliteStorageFlight]', JSON.stringify(event)),
} = {}) {
  if (!enabled) return execute => execute;
  const operations = new Set(['get', 'put', 'delete', 'list', 'entries', 'health',
    'watch', 'task-list', 'task-discovery', 'task-runtime', 'email-routing']);
  const categories = new Set(['tasks', 'task-runs', 'deploy', 'system-settings',
    'settings', 'chat-history-cache', 'remote-sessions', 'managed-task-runtime',
    'workspaces', 'agents', 'packages']);
  const actions = new Set(['event.append', 'event.claim', 'event.get', 'event.list-recent', 'follow-up.defer', 'follow-up.delete', 'follow-up.list', 'follow-up.prepare', 'follow-up.ready', 'lease.acquire', 'lease.available', 'lease.release', 'notification.claim', 'progress.claim', 'progress.release', 'run.adopt-provider-owner', 'run.attach-provider', 'run.attach-provider-for-run', 'run.claim', 'run.claim-id', 'run.converge-success', 'run.enqueue', 'run.finish', 'run.get', 'run.get-active-session', 'run.get-active-task', 'run.get-execution', 'run.get-latest-summaries', 'run.get-resumable-session', 'run.heartbeat', 'run.list', 'run.list-active', 'run.list-capacity', 'run.list-owned-providers', 'run.list-recovery', 'run.mark-running', 'run.pause', 'run.pause-task', 'run.pause-until', 'run.rebind-providerless-session', 'run.recover-expired', 'run.reopen-succeeded-continuation', 'run.requeue-dead-provider', 'run.requeue-owned-provider', 'run.requeue-owned-startup', 'run.requeue-providerless-active', 'run.resume', 'run.set-priority', 'run.set-state', 'run.takeover-stale-provider-owner', 'run.wait-for-resource', 'task.advance-next-run']);
  let windowStart = now();
  let count = 0;
  let sequence = 0;
  return execute => message => {
    const started = now();
    if (started - windowStart >= 60_000) { windowStart = started; count = 0; }
    if (count >= 20) return execute(message);
    count += 1;
    const category = typeof message.namespace === 'string' ? message.namespace.split('/')[0] : '';
    const metadata = {
      correlation: ++sequence,
      operation: operations.has(message.operation) ? message.operation : 'other',
      namespace_category: categories.has(category) ? category : 'other',
      ...(actions.has(message.action) ? { action: message.action } : {}),
    };
    // Observability must never change storage behavior, even if the output sink fails.
    const report = event => { try { emit(event); } catch {} };
    report({ ...metadata, phase: 'begin' });
    let succeeded = false;
    try { const result = execute(message); succeeded = true; return result; }
    finally {
      report({ ...metadata, phase: 'finish', status: succeeded ? 'ok' : 'error',
        elapsed_ms: Math.max(0, Math.round(now() - started)) });
    }
  };
};
