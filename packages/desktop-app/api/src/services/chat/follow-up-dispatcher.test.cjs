'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { Worker } = require('node:worker_threads');
const ts = require('typescript');

// Compile these small modules in memory; isolated checkouts need no writable dependencies.
require.extensions['.ts'] = (module, filename) => {
  const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
    },
  });
  module._compile(result.outputText, filename);
};
const { FollowUpDispatcher } = require('./follow-up-dispatcher.ts');
const { DurablePendingUserMessageStore } = require('./durable-pending-user-message-store.ts');

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-dispatch-'));
  const databasePath = path.join(root, 'state.sqlite');
  let worker;
  let nextId = 0;
  const pending = new Map();
  async function open() {
    worker = new Worker(path.join(__dirname, '../core/sqlite-storage-worker.cjs'), {
      workerData: { databasePath, betterSqlitePath: '' },
    });
    await new Promise((resolve, reject) => {
      worker.on('error', reject);
      worker.on('message', (reply) => {
        if (reply.ready) return resolve();
        const request = pending.get(reply.id);
        if (!request) return;
        pending.delete(reply.id);
        if (reply.error) request.reject(new Error(reply.error));
        else request.resolve(reply.result);
      });
    });
  }
  await open();
  t.after(async () => {
    await worker.terminate();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const storage = {
    taskRuntime(action, payload = {}) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, operation: 'task-runtime', action, payload });
      });
    },
  };
  const mailbox = new DurablePendingUserMessageStore(path.join(root, 'mailbox'));
  mailbox.setNativeUserInput('session', true);
  const state = {
    owner: false,
    stopped: false,
    starts: 0,
    failure: false,
    launching: null,
  };
  const dispatcher = new FollowUpDispatcher({
    storage,
    hasOwner: () => state.owner,
    hasPending: (sessionId, messageId) => mailbox.hasPending(sessionId, messageId),
    stopped: () => state.stopped,
    launch: async () => {
      state.starts++;
      if (state.launching) await state.launching;
      if (state.failure) throw new Error('Proxy unavailable');
      state.owner = true;
      return true;
    },
  });
  const intent = (messageId = 'message') => ({
    agentId: 'agent',
    sessionId: 'session',
    sessionPath: root,
    messageId,
    userInitiated: true,
  });
  const publish = (messageId = 'message', message = '全文🙂 final words') =>
    mailbox.queue('session', {
      message,
      idempotencyKey: messageId,
      queuedAt: Date.now(),
    });
  async function accept(messageId = 'message') {
    const record = await dispatcher.prepare(intent(messageId));
    publish(messageId);
    await dispatcher.ready(record);
    return record;
  }
  const rows = () => storage.taskRuntime('follow-up.list', { sessionId: 'session' });
  return {
    dispatcher,
    mailbox,
    state,
    storage,
    intent,
    publish,
    accept,
    rows,
    restart: async () => {
      await worker.terminate();
      await open();
    },
  };
}

test('reply/exit/follow-up wakes once even when a transport helper survives', async (t) => {
  const f = await fixture(t);
  const record = await f.accept();
  assert.equal(await f.dispatcher.dispatch(record), true);
  assert.equal(f.state.starts, 1);
  assert.equal(f.mailbox.hasPending('session', 'message'), true, 'startup is not delivery');
  await f.dispatcher.reconcile('session');
  assert.equal(f.state.starts, 1);
});

test('arrival during releasing is retained and release reconciliation ignores deferred due time', async (t) => {
  const f = await fixture(t);
  f.state.owner = true;
  const record = await f.accept();
  assert.equal(await f.dispatcher.dispatch(record), false);
  assert.equal(f.state.starts, 0);
  f.state.owner = false;
  await f.dispatcher.reconcile('session');
  assert.equal(f.state.starts, 1);
});

test('crash before ready recovers the published mailbox using the same persisted intent', async (t) => {
  const f = await fixture(t);
  await f.dispatcher.prepare(f.intent());
  await f.dispatcher.reconcile('session');
  assert.equal((await f.rows()).length, 1, 'an in-flight prepare must not be deleted');
  f.publish();
  await f.restart();
  await f.dispatcher.reconcile('session');
  assert.equal(f.state.starts, 1);
});

test('startup failure releases the lease and retains durable input for a later successful dispatch', async (t) => {
  const f = await fixture(t);
  const record = await f.accept();
  f.state.failure = true;
  await assert.rejects(f.dispatcher.dispatch(record), /Proxy unavailable/);
  assert.equal((await f.rows()).length, 1);
  assert.equal(f.mailbox.hasPending('session', 'message'), true);
  f.state.failure = false;
  await f.dispatcher.reconcile('session');
  assert.equal(f.state.starts, 2);
});

test('exact full native acknowledgement cleans wake work without replay after runtime restart', async (t) => {
  const f = await fixture(t);
  const record = await f.accept();
  await f.dispatcher.dispatch(record);
  assert.throws(
    () => f.mailbox.acknowledgeNativeUserEntry('session', 'message', 'truncated'),
    /mismatch/i,
  );
  assert.equal(f.mailbox.hasPending('session', 'message'), true);
  f.mailbox.acknowledgeNativeUserEntry('session', 'message', '全文🙂 final words');
  f.state.owner = false;
  await f.restart();
  await f.dispatcher.reconcile('session');
  assert.equal(f.state.starts, 1);
  assert.equal((await f.rows()).length, 0);
});

test('duplicate client IDs share wake work; identical text with different IDs remains distinct', async (t) => {
  const f = await fixture(t);
  const a = await f.accept('a');
  const retry = await f.accept('a');
  const b = await f.accept('b');
  assert.equal(a.id, retry.id);
  assert.notEqual(a.id, b.id);
  assert.equal((await f.rows()).length, 2);
  assert.equal(f.mailbox.peekNativeUserEntries('session').length, 2);
});

test('overlapping dispatchers cannot launch two session writers', async (t) => {
  const f = await fixture(t);
  const record = await f.accept();
  let release;
  f.state.launching = new Promise((resolve) => {
    release = resolve;
  });
  const first = f.dispatcher.dispatch(record);
  while (!f.state.starts) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await f.dispatcher.dispatch(record), false);
  release();
  assert.equal(await first, true);
  assert.equal(f.state.starts, 1);
});

test('Stop cancels prior wake work, preserves payload, and only a later continuation wakes', async (t) => {
  const f = await fixture(t);
  const record = await f.accept();
  f.state.stopped = true;
  assert.equal(await f.dispatcher.dispatch(record), false);
  assert.equal(f.state.starts, 0);
  assert.equal((await f.rows()).length, 0);
  assert.equal(f.mailbox.hasPending('session', 'message'), true);
  f.publish('passive');
  f.state.stopped = false;
  await f.dispatcher.reconcile('session');
  assert.equal(f.state.starts, 0, 'enqueue-only input has no dispatch intent');
  const next = await f.accept('later-human');
  await f.dispatcher.dispatch(next);
  assert.equal(f.state.starts, 1);
});

test('reconciliation is bounded and rotates blocked work through the due index', async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 51; i++) await f.accept(String(i));
  const rows = await f.storage.taskRuntime('follow-up.list', {
    now: Date.now() + 1,
  });
  assert.equal(rows.length, 50);
  f.state.owner = true;
  for (const row of rows) await f.dispatcher.dispatch(row);
  const next = await f.storage.taskRuntime('follow-up.list', {
    now: Date.now() + 1,
  });
  assert.equal(next.length, 1);
});
