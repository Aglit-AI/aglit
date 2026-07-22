'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');

const databasePath = process.argv[2];
if (!databasePath) throw new Error('database path argument is required');

const worker = new Worker(path.resolve(__dirname, '..', 'core', 'sqlite-storage-worker.cjs'), {
  workerData: {
    databasePath,
    betterSqlitePath: require.resolve('better-sqlite3'),
  },
});

const pending = new Map();
let nextId = 1;

worker.on('message', message => {
  if (message.ready) {
    process.send?.({ ready: true });
    return;
  }
  const requestId = pending.get(message.id);
  if (requestId === undefined) return;
  pending.delete(message.id);
  process.send?.({
    requestId,
    ...(message.error ? { error: message.error } : { result: message.result }),
  });
});

worker.on('error', error => {
  process.send?.({ fatal: error.message });
  process.exitCode = 1;
});

process.on('message', message => {
  if (message?.close) {
    void worker.terminate().finally(() => process.exit(0));
    return;
  }
  const workerId = nextId++;
  pending.set(workerId, message.requestId);
  worker.postMessage({
    id: workerId,
    operation: 'task-runtime',
    namespace: '',
    action: message.action,
    payload: message.payload ?? {},
  });
});
