'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Worker } = require('node:worker_threads');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

test(
  'real storage worker imports once, serves scoped projection and observes independent writes',
  { timeout: 10000 },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'agli-discovery-worker-'));
    const databasePath = join(directory, 'storage.sqlite');
    const legacyPath = join(directory, 'tasks.json');
    const task = (id, agentId = 'agle') => ({
      id,
      name: id,
      ticketId: 'AGLI-' + id.replace(/\D/g, ''),
      workspaceId: 'squad',
      status: 'active',
      sequence: { tool: { config: { agentId } } },
    });
    writeFileSync(
      legacyPath,
      JSON.stringify({
        'task:own1': task('own1'),
        'task:own2': task('own2'),
        'task:foreign3': task('foreign3', 'outside'),
      })
    );
    const worker = new Worker(join(__dirname, 'sqlite-storage-worker.cjs'), {
      workerData: { databasePath },
    });
    const pending = new Map();
    let nextId = 0;
    worker.on('message', message => {
      const continuation = pending.get(message.id);
      if (continuation) {
        pending.delete(message.id);
        message.error
          ? continuation.reject(new Error(message.error))
          : continuation.resolve(message.result);
      }
    });
    const request = query =>
      new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        worker.postMessage({
          id,
          operation: 'task-discovery',
          namespace: 'tasks',
          legacyPath,
          workspaceId: 'squad',
          agentId: 'agle',
          authorizedAgentIds: ['agle'],
          query,
        });
      });
    let db;
    try {
      const [ready] = await once(worker, 'message');
      assert.equal(ready.ready, true);
      const first = await request({ limit: 1 });
      assert.equal(first.tasks.length, 1);
      assert.equal(first.has_more, true);
      assert.ok(first.tasks[0].task_id.startsWith('own'));
      // Canonical SQLite is authoritative. Later pages must not hydrate a restored catalogue.
      writeFileSync(legacyPath, '{invalid restored catalogue');
      const second = await request({ limit: 1, cursor: first.next_cursor });
      assert.equal(second.tasks.length, 1);
      assert.notEqual(first.tasks[0].task_id, second.tasks[0].task_id);
      db = new DatabaseSync(databasePath);
      const changed = { ...task('own1'), status: 'paused' };
      db.prepare('UPDATE storage_entries SET value=?,updated_at=? WHERE namespace=? AND key=?').run(
        JSON.stringify(changed),
        Date.now(),
        'tasks',
        'task:own1'
      );
      const updated = await request({ search: 'AGLI-1', status: 'paused' });
      assert.equal(updated.tasks[0].task_id, 'own1');
      assert.equal(updated.tasks[0].status, 'paused');
      db.prepare('UPDATE storage_entries SET deleted=1 WHERE namespace=? AND key=?').run(
        'tasks',
        'task:own1'
      );
      assert.equal((await request({ search: 'AGLI-1' })).tasks.length, 0);
    } finally {
      db?.close();
      await worker.terminate();
      rmSync(directory, { recursive: true, force: true });
    }
  }
);
