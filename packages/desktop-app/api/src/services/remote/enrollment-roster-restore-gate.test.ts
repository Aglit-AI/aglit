import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EnrollmentRosterCoolingDown, EnrollmentRosterRestoreGate } from './enrollment-roster-restore-gate';

test('coalesces a roster outage and retries after the cooldown without caching trust', async () => {
  let now = 1_000;
  let calls = 0;
  const gate = new EnrollmentRosterRestoreGate<string | null>(() => now);
  const failure = new Error('Roster unavailable');
  const unavailable = async () => {
    calls++;
    throw failure;
  };
  const first = gate.read(unavailable);
  const concurrent = gate.read(unavailable);
  await Promise.all([
    assert.rejects(first, (error: unknown) => error === failure),
    assert.rejects(concurrent, (error: unknown) =>
      error instanceof EnrollmentRosterCoolingDown && error.retryAfterSeconds === 15),
  ]);
  now += 14_999;
  await assert.rejects(gate.read(unavailable), (error: unknown) =>
    error instanceof EnrollmentRosterCoolingDown && error.retryAfterSeconds === 1);
  assert.equal(calls, 1);
  now++;
  assert.equal(await gate.read(async () => 'current roster'), 'current roster');
  assert.equal(gate.retryAfterSeconds, 0);
  assert.equal(await gate.read(async () => null), null);
  await assert.rejects(gate.read(unavailable), (error: unknown) => error === failure);
  assert.equal(calls, 2);
});
