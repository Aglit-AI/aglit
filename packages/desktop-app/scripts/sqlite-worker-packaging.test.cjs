'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Worker } = require('node:worker_threads');
const asar = require('@electron/asar');

test(
  'standalone Node storage worker answers health and scoped discovery from the unpacked archive',
  { timeout: 15000 },
  async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-storage-package-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const relative = 'dist-electron/desktop-app/api/src/services/core';
    const input = path.join(dir, 'input');
    fs.mkdirSync(path.join(input, relative), { recursive: true });
    for (const file of [
      'sqlite-storage-worker.cjs',
      'sqlite-task-list-index.cjs',
      'sqlite-task-discovery-index.cjs',
      'sqlite-storage-revisions.cjs',
      'sqlite-email-routing-index.cjs',
    ]) {
      fs.copyFileSync(
        path.resolve(__dirname, '../api/src/services/core', file),
        path.join(input, relative, file)
      );
    }
    const config = require('../electron-builder.config.cjs');
    const unpack = config.asarUnpack.filter(p => p.startsWith(relative + '/'));
    const archive = path.join(dir, 'app.asar');
    await asar.createPackageWithOptions(input, archive, {
      unpack: '{' + unpack.map(p => '**/' + p).join(',') + '}',
    });
    t.after(() => asar.uncache(archive));
    const entry = path.join(archive + '.unpacked', relative, 'sqlite-storage-worker.cjs');
    const worker = new Worker(entry, {
      workerData: { databasePath: path.join(dir, 'storage.sqlite') },
    });
    t.after(() => worker.terminate());
    let health;
    const response = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Packaged worker did not answer health')),
        5000
      );
      timer.unref();
      worker.on('error', reject);
      worker.on('message', message => {
        if (message.ready) worker.postMessage({ id: 'package-health', operation: 'health' });
        if (message.id === 'package-health') {
          health = message;
          worker.postMessage({
            id: 'package-discovery',
            operation: 'task-discovery',
            namespace: 'tasks',
            legacyPath: path.join(dir, 'tasks.json'),
            workspaceId: 'squad',
            agentId: 'agle',
            authorizedAgentIds: ['agle'],
            query: { limit: 1 },
          });
        }
        if (message.id === 'package-discovery') {
          clearTimeout(timer);
          resolve(message);
        }
      });
    });
    assert.equal(health.error, undefined);
    assert.equal(health.result, true);
    assert.equal(response.error, undefined);
    assert.deepEqual(response.result.tasks, []);
    await worker.terminate();
  }
);
