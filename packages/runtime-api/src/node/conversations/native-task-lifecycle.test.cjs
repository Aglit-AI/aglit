'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

function load(file, read) {
  const module = { exports: {} };
  vm.runInNewContext(transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs' }).code, {
    module, exports: module.exports, Date,
    require(id) {
      if (id === './session-timeline-log') return { readFirstSessionTimelineEntriesAsync: read };
      if (id === './task-lifecycle-history') return load(path.join(__dirname, 'task-lifecycle-history.ts'), read);
      throw Error('Unexpected dependency ' + id);
    },
  });
  return module.exports;
}

test('native transcript retains verified creation receipt without rewriting the original audit', async () => {
  const entry = { role: 'system', content: 'System created this task', timestamp: '2026-11-12T16:51:42.178Z', sequence: 1,
    metadata: { source: 'task_lifecycle', taskLifecycle: { eventId: 'original-event', action: 'created', actorLabel: 'System', taskId: 'child' } } };
  let reads = 0;
  const { readNativeTaskCreationMessage: read } = load(path.join(__dirname, 'native-task-lifecycle.ts'), async (directory, limit) => {
    reads++; assert.equal(directory, '/owned/session'); assert.equal(limit, 8); return [entry];
  });
  const resolve = async input => {
    assert.equal(input.taskId, 'child'); assert.equal(input.employeeId, 'agent'); assert.equal(input.sessionId, 'chat');
    return { actorLabel: 'Agle (AGLE-68)', navigation: { sessionId: 'controller-chat' } };
  };
  const message = await read('/owned/session', 'agent', 'chat', false, resolve);
  assert.equal(message.content, 'Agle (AGLE-68) created this task');
  assert.equal(message.metadata.taskLifecycle.navigation.sessionId, 'controller-chat');
  assert.equal(message.metadata.taskLifecycle.eventId, 'original-event');
  assert.equal(message.metadata.timelineSequence, 1);
  assert.equal(entry.content, 'System created this task');
  assert.equal(reads, 1);
  assert.equal(await read('/other/session', 'agent', 'fork', true, resolve), undefined);
  assert.equal(reads, 1, 'fork must not read its source lifecycle');
});

test('native history does not fabricate a creation event for ordinary chats', async () => {
  const { readNativeTaskCreationMessage: read } = load(path.join(__dirname, 'native-task-lifecycle.ts'), async () => [
    { role: 'user', content: 'Hi', metadata: {} },
  ]);
  assert.equal(await read('/owned/session', 'agent', 'chat', false, undefined), undefined);
});
