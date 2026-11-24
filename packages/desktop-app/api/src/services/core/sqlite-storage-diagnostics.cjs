'use strict';

// Bounded best-effort artifact delivery bypasses packaged console log filtering. Only
// sanitized events reach this sink; failures/drop limits must not affect storage.
function createArtifactSink(name, logDirectory) {
  let queue = Promise.resolve();
  let pending = 0;
  return event => {
    if (pending >= 64) return;
    const line = JSON.stringify(event) + '\n';
    pending += 1;
    queue = queue.then(async () => {
      const fs = require('node:fs/promises');
      const path = require('node:path');
      let directory = typeof logDirectory === 'function' ? logDirectory() : logDirectory;
      if (!directory) {
        const data = require('node:worker_threads').workerData;
        if (typeof data?.databasePath === 'string') directory = path.join(path.dirname(data.databasePath), 'logs');
      }
      if (!directory) return;
      await fs.mkdir(directory, { recursive: true });
      const file = path.join(directory, name);
      let size = 0;
      try { size = (await fs.stat(file)).size; } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (size + Buffer.byteLength(line) > 256 * 1024) {
        try { await fs.unlink(file + '.previous'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        try { await fs.rename(file, file + '.previous'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      await fs.appendFile(file, line, { encoding: 'utf8', mode: 0o600 });
    }).catch(() => undefined).finally(() => { pending -= 1; });
  };
}

// Explicitly enabled operation metadata only. Never log keys, values, SQL, errors or paths.
module.exports = function createStorageDiagnostics({
  enabled = process.env.AGLIT_STORAGE_DIAGNOSTICS === '1',
  now = () => require('node:perf_hooks').performance.now(),
  emit,
  logDirectory,
} = {}) {
  if (!enabled) return execute => execute;
  emit ||= createArtifactSink('storage-worker-flight.jsonl', logDirectory);
  const operations = new Set(['get', 'put', 'delete', 'list', 'entries', 'health',
    'watch', 'task-list', 'task-discovery', 'task-runtime', 'email-routing']);
  const categories = new Set(['tasks', 'task-runs', 'deploy', 'system-settings',
    'settings', 'chat-history-cache', 'remote-sessions', 'managed-task-runtime',
    'workspaces', 'agents', 'packages']);
  const actions = new Set(['event.append', 'event.claim', 'event.get', 'event.list-recent', 'follow-up.defer', 'follow-up.delete', 'follow-up.list', 'follow-up.prepare', 'follow-up.ready', 'lease.acquire', 'lease.available', 'lease.release', 'notification.claim', 'progress.claim', 'progress.release', 'run.adopt-provider-owner', 'run.attach-provider', 'run.attach-provider-for-run', 'run.claim', 'run.claim-id', 'run.converge-success', 'run.enqueue', 'run.finish', 'run.get', 'run.get-active-session', 'run.get-active-task', 'run.get-prerequisite-state', 'run.get-execution', 'run.get-latest-summaries', 'run.list-summaries', 'run.get-resumable-session', 'run.heartbeat', 'run.has-live-owner', 'run.list', 'run.list-active', 'run.list-capacity', 'run.list-owned-providers', 'run.list-recovery', 'run.mark-running', 'run.pause', 'run.pause-task', 'run.pause-until', 'run.rebind-providerless-session', 'run.recover-expired', 'run.reopen-succeeded-continuation', 'run.requeue-dead-provider', 'run.requeue-owned-provider', 'run.requeue-owned-startup', 'run.requeue-providerless-active', 'run.resume', 'run.set-priority', 'run.set-state', 'run.takeover-stale-provider-owner', 'run.wait-for-resource', 'task.advance-next-run']);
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


// Main-thread boundaries missing from worker-only traces. No record identity or content leaves
// this module. Off mode does not inspect payloads/results or traverse rows.
module.exports.createBackendDiagnostics = function createBackendDiagnostics({
  enabled = process.env.AGLIT_STORAGE_DIAGNOSTICS === '1',
  now = () => require('node:perf_hooks').performance.now(),
  emit,
  logDirectory,
} = {}) {
  if (!enabled) return { begin: () => null, projectEntries: (_namespace, _rows, execute) => execute() };
  emit ||= createArtifactSink('storage-main-boundary.jsonl', logDirectory);
  const operations = new Set(['get', 'put', 'delete', 'list', 'entries', 'health', 'watch',
    'task-list', 'task-discovery', 'task-runtime', 'email-routing']);
  const categories = new Set(['tasks', 'task-runs', 'deploy', 'system-settings', 'settings',
    'chat-history-cache', 'remote-sessions', 'managed-task-runtime', 'workspaces', 'agents', 'packages']);
  let windowStart = now();
  let count = 0;
  const reserve = () => {
    const timestamp = now();
    if (timestamp - windowStart >= 60_000) { windowStart = timestamp; count = 0; }
    if (count >= 20) return false;
    count += 1;
    return true;
  };
  const category = namespace => {
    const value = typeof namespace === 'string' ? namespace.split('/')[0] : '';
    return categories.has(value) ? value : 'other';
  };
  const report = event => { try { emit(event); } catch {} };
  // Count only a bounded string sample; never serialize an object to measure it.
  const shape = (operation, result) => {
    const rows = Array.isArray(result) ? result : null;
    const rowCount = rows ? rows.length : 0;
    let sampledRows = 0;
    let remaining = 64 * 1024;
    let bytes = 0;
    let truncated = false;
    const add = value => {
      if (typeof value !== 'string') return;
      const length = Math.min(value.length, remaining);
      const encodedBytes = Buffer.byteLength(value.slice(0, length), 'utf8');
      const sampledBytes = Math.min(encodedBytes, remaining);
      bytes += sampledBytes;
      remaining -= sampledBytes;
      if (length < value.length || sampledBytes < encodedBytes) truncated = true;
    };
    if (rows) {
      for (const row of rows.slice(0, 256)) {
        sampledRows += 1;
        // Entry keys are deliberately neither measured nor emitted.
        add(operation === 'entries' && Array.isArray(row) ? row[1] : row);
        if (remaining === 0) break;
      }
      if (sampledRows < rowCount) truncated = true;
    } else add(result);
    return { result_rows: rowCount, sampled_rows: sampledRows,
      sampled_string_utf8_bytes: bytes, sample_truncated: truncated };
  };
  return {
    begin(operation, namespace, pending, payload) {
      if (!reserve()) return null;
      const started = now();
      const metadata = { operation: operations.has(operation) ? operation : 'other',
        namespace_category: category(namespace) };
      report({ ...metadata, phase: 'dispatch_begin', pending,
        input_rows: Array.isArray(payload.tasks) ? payload.tasks.length : 0,
        input_value_code_units: typeof payload.value === 'string' ? payload.value.length : 0 });
      return {
        dispatched() { report({ ...metadata, phase: 'dispatch_end',
          dispatch_elapsed_ms: Math.max(0, Math.round(now() - started)) }); },
        finish(status, result, pending) {
          report({ ...metadata, phase: 'response', status, pending,
            elapsed_ms: Math.max(0, Math.round(now() - started)), ...shape(operation, result) });
        },
      };
    },
    projectEntries(namespace, rows, execute) {
      if (!reserve()) return execute();
      const started = now();
      let succeeded = false;
      try { const result = execute(); succeeded = true; return result; }
      finally { report({ operation: 'entries', namespace_category: category(namespace),
        phase: 'parse', status: succeeded ? 'ok' : 'error', result_rows: rows.length,
        parse_elapsed_ms: Math.max(0, Math.round(now() - started)) }); }
    },
  };
};
