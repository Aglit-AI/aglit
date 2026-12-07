const assert = require('node:assert/strict');
const { test } = require('node:test');
const { collectNotificationDevices } = require('./notificationDeviceResults.ts');

test('responding computers keep their cards while two computers fail', () => {
  const devices = [
    ...['Agle', 'Eglit', 'Miki'].map(name => ({ deviceId: name, name, snapshotError: false,
      live: { attention: [`${name} card`], incomplete: false } })),
    { deviceId: 'Milly', name: 'Milly', snapshotError: true },
    { deviceId: 'Joe', name: 'Joe', snapshotError: false },
  ];
  const cards = ['Agle card', 'Eglit card', 'Miki card'];
  const pending = collectNotificationDevices(devices);
  assert.deepEqual([...pending.pushedByDevice.values()].flat(), cards);
  assert.deepEqual(pending.failedChecks.map(({ name }) => name), ['Milly']);

  const timedOut = { ...devices[4], snapshot: { incomplete: true, snapshotUnavailable: true } };
  const result = collectNotificationDevices([...devices.slice(0, 4), timedOut]);
  assert.deepEqual([...result.pushedByDevice.values()].flat(), cards);
  assert.deepEqual(result.failedChecks.filter(check => check.unavailable).map(({ name }) => name), ['Milly', 'Joe']);
});

test('an incomplete live frame with no verified rows does not override the snapshot', () => {
  const result = collectNotificationDevices([{ deviceId: 'Agle', name: 'Agle', snapshotError: false,
    live: { incomplete: true } }]);
  assert.equal(result.pushedByDevice.has('Agle'), false);
  assert.deepEqual(result.failedChecks, [{ deviceId: 'Agle', name: 'Agle', unavailable: false }]);
});
