'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { once } = require('node:events');
const { stripTypeScriptTypes } = require('node:module');

function loadChatModule(fileName) {
  const code = fs.readFileSync(path.join(__dirname, '..', 'chat', fileName), 'utf8');
  return import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(code, { mode: 'transform' })));
}

test('verified input survives worker restart and cannot be admitted again', { timeout: 10000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'verified-chat-input-'));
  const databasePath = path.join(directory, 'runtime.sqlite');
  const workerPath = path.join(__dirname, 'sqlite-storage-worker.cjs');
  let worker;
  async function start(readOnly = false) {
    if (worker) await worker.terminate();
    worker = new Worker(workerPath, { workerData: { databasePath, readOnly } });
    const [ready] = await once(worker, 'message');
    assert.equal(ready.ready, true);
    const activeWorker = worker;
    let nextId = 0;
    return (action, payload) => new Promise((resolve, reject) => {
      const id = ++nextId;
      function receive(response) {
        if (response.id !== id) return;
        activeWorker.off('message', receive);
        if (response.error) reject(new Error(response.error));
        else resolve(response.result);
      }
      activeWorker.on('message', receive);
      activeWorker.postMessage({ id, operation: 'task-runtime', action, payload });
    });
  }

  try {
    const input = { employeeId: 'employee', sessionId: 'chat', messageId: 'message', input: 'verified payload',
      followUpSessionPath: path.join(directory, 'chat') };
    let workerRequest = await start();
    const request = (action, payload) => workerRequest(`chat.verified-input.${action}`, payload);
    const dispatchId = JSON.stringify(['verified-input', input.employeeId, input.sessionId, input.messageId]);
    await workerRequest('follow-up.prepare', { id: dispatchId, sessionId: input.sessionId, intent: {} });
    await assert.rejects(request('admit', input), /unique constraint/i);
    assert.equal(await request('read', input), null);
    await workerRequest('follow-up.delete', { id: dispatchId });
    const results = await Promise.all([request('admit', input), request('admit', input)]);
    assert.deepEqual(results.map(result => result.status).sort(), ['accepted', 'duplicate']);
    const { digest, acceptedAt } = results.find(result => result.status === 'accepted');
    assert.deepEqual(results.find(result => result.status === 'duplicate'), { status: 'duplicate', digest, acceptedAt });
    await start(true);
    workerRequest = await start();
    assert.equal(await request('read', { ...input, employeeId: 'other-employee' }), null);
    assert.equal(await request('read', { ...input, sessionId: 'other-chat' }), null);
    assert.deepEqual(await request('read', input), { digest, acceptedAt, pending: true });
    assert.deepEqual(await request('read-pending', input), { digest, acceptedAt, input: input.input });
    const wakes = await workerRequest('follow-up.list', { sessionId: input.sessionId });
    assert.equal(wakes.length, 1);
    assert.equal(wakes[0].id, dispatchId);
    assert.equal(wakes[0].created_at, acceptedAt);
    assert.deepEqual(JSON.parse(wakes[0].payload), {
      employeeId: input.employeeId, sessionId: input.sessionId, messageId: input.messageId,
      sessionPath: input.followUpSessionPath, userInitiated: true, verifiedInput: true,
    });
    const pending = await request('list-pending', { limit: 10 });
    assert.equal(pending.length, 1);
    assert.equal(pending[0].pending_input, input.input);
    assert.equal((await request('admit', { ...input, input: 'other payload' })).status, 'conflict');
    assert.equal((await request('admit', { ...input, followUpSessionPath: path.join(directory, 'other') })).status, 'conflict');
    assert.equal(await request('acknowledge', { ...input, sessionId: 'other-chat', digest }), false);
    assert.equal(await request('acknowledge', { ...input, digest: '0'.repeat(64) }), false);
    assert.equal((await workerRequest('follow-up.list', { sessionId: input.sessionId })).length, 1);
    const { VerifiedChatInputStore } = await loadChatModule('verified-chat-input-store.ts');
    const { FollowUpDispatcher } = await loadChatModule('follow-up-dispatcher.ts');
    const storage = { taskRuntime: (action, payload) => workerRequest(action, payload) };
    const store = new VerifiedChatInputStore(storage);
    let stopped = true;
    let owner = false;
    let published = false;
    let delivered = false;
    let launches = 0;
    const mailbox = {
      hasVerifiedNativeDelivery: (sessionId, expectedDigest) => delivered &&
        sessionId === input.sessionId && expectedDigest === digest,
      queueVerifiedNativeInput: (...args) => {
        assert.deepEqual(args, [input.sessionId, digest, input.input, acceptedAt]);
        if (published) return false;
        published = true;
        return true;
      },
      hasPending: (sessionId, key) => published && sessionId === input.sessionId && key === `verified-input:${digest}`,
    };
    const dispatcher = new FollowUpDispatcher({
      storage,
      hasOwner: () => owner,
      hasPending: () => { throw Error('Verified input must not use the legacy pending check'); },
      stopped: () => stopped,
      reconcileVerified: (intent, canPublish) => store.reconcileNativeMailbox(intent, mailbox, canPublish),
      launch: async () => { launches++; owner = true; return true; },
    });
    assert.equal(await dispatcher.dispatch(wakes[0]), false);
    assert.equal(published, false);
    assert.equal((await workerRequest('follow-up.list', { sessionId: input.sessionId })).length, 1);
    stopped = false;
    assert.equal(await dispatcher.dispatch(wakes[0]), true);
    workerRequest = await start();
    assert.deepEqual(await request('read-pending', input), { digest, acceptedAt, input: input.input });
    const [recoveredWake] = await workerRequest('follow-up.list', { sessionId: input.sessionId });
    assert.equal(recoveredWake.id, dispatchId);
    assert.equal(await dispatcher.dispatch(recoveredWake), false);
    assert.equal(launches, 1);
    delivered = true;
    stopped = true;
    assert.equal(await dispatcher.dispatch(recoveredWake), false);
    workerRequest = await start();
    assert.deepEqual(await request('list-pending', { limit: 10 }), []);
    assert.deepEqual(await request('read', input), { digest, acceptedAt, pending: false });
    assert.equal(await request('read-pending', input), null);
    assert.equal((await request('admit', input)).status, 'duplicate');
    assert.equal((await request('admit', { ...input, input: 'other payload' })).status, 'conflict');
    assert.deepEqual(await workerRequest('follow-up.list', { sessionId: input.sessionId }), []);
  } finally {
    if (worker) await worker.terminate();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
