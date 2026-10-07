const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');
// Native type erasure keeps this focused test dependency-free in a sparse checkout.
// Use ESM for the real module, regardless of the surrounding package's CJS setting.
const source = stripTypeScriptTypes(
  fs.readFileSync(path.join(__dirname, 'default-device-tasks.ts'), 'utf8')
);
const modulePromise = import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
);

function service(initial = []) {
  const tasks = [...initial];
  let creates = 0;
  return {
    tasks,
    get creates() {
      return creates;
    },
    async listTasks() {
      return tasks;
    },
    async createTask(payload) {
      creates++;
      const task = { ...payload, id: `created-${creates}` };
      tasks.push(task);
      return task;
    },
  };
}

test('daily default uses the device key, local date, wake catch-up and native approvals', async () => {
  const { buildDefaultDeviceMaintenanceTask } = await modulePromise;
  const task = buildDefaultDeviceMaintenanceTask(
    'device-a',
    'America/Los_Angeles',
    new Date('2026-10-07T01:00:00Z')
  );
  assert.equal(task.systemTaskKey, 'daily-device-maintenance:device-a');
  assert.deepEqual(task.trigger, [
    {
      type: 'time',
      frequency: 'daily',
      startDate: '2026-10-06',
      timeOfDay: '03:00',
      timezone: 'America/Los_Angeles',
      runOnNextAvailability: true,
    },
  ]);
  assert.equal(task.sequence.tool.config.toolId, 'p1_chat');
  assert.equal(task.sequence.tool.config.metadata.taskExecution.autoApproveTools, false);
  assert.throws(() => buildDefaultDeviceMaintenanceTask('', 'UTC'), /identity/);
  assert.throws(() => buildDefaultDeviceMaintenanceTask('device-a', 'invalid/timezone'));
});

test('seeding is idempotent per owning device and concurrent seeds share one creation', async () => {
  const { ensureDefaultDeviceTasks } = await modulePromise;
  const store = service();
  const result = await Promise.all(
    Array.from({ length: 5 }, () => ensureDefaultDeviceTasks(store, 'device-a', 'UTC'))
  );
  assert.equal(store.creates, 1);
  assert.ok(result.every(task => task.id === result[0].id));
  await ensureDefaultDeviceTasks(store, 'device-a', 'UTC');
  assert.equal(store.creates, 1);
  await ensureDefaultDeviceTasks(store, 'device-b', 'UTC');
  assert.equal(store.creates, 2);
});

test('existing pause, completion, custom cadence and chat survive registration', async () => {
  const { ensureDefaultDeviceTasks } = await modulePromise;
  for (const status of ['paused', 'completed', 'active']) {
    const original = {
      id: 'saved',
      isSystemTask: true,
      systemTaskKey: 'daily-device-maintenance:device-a',
      status,
      trigger: [],
      chatSessionId: 'existing-chat',
      description: 'user edits',
    };
    const store = service([original]);
    assert.equal(await ensureDefaultDeviceTasks(store, 'device-a', 'UTC'), original);
    assert.equal(store.creates, 0);
    assert.deepEqual(store.tasks, [original]);
  }
});

test('failed registration releases single-flight state for a supported retry', async () => {
  const { ensureDefaultDeviceTasks } = await modulePromise;
  const store = service();
  let failed = false;
  const read = store.listTasks;
  store.listTasks = async () => {
    if (!failed) {
      failed = true;
      throw new Error('storage unavailable');
    }
    return read();
  };
  await assert.rejects(ensureDefaultDeviceTasks(store, 'device-a', 'UTC'), /unavailable/);
  await ensureDefaultDeviceTasks(store, 'device-a', 'UTC');
  assert.equal(store.creates, 1);
});
