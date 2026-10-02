import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findOrphanedProviderReplacements, isBoundGrokCommand, isMatchingProviderBirth } from './orphan-provider-replacement';

const orphan = {
  streamId: 'old-stream', agentId: 'agent', sessionId: 'chat', provider: 'grok',
  pid: 21, ownerProcessPid: 11, status: 'active',
};
const find = (records: (typeof orphan)[], live = [21], replacementPid?: number) =>
  findOrphanedProviderReplacements({ records, agentId: 'agent', sessionId: 'chat',
    provider: 'grok', replacementPid, ownerPid: 31, isAlive: pid => live.includes(pid) });

test('replacement identifies the detached live CLI before startup can overwrite its owner record', () => {
  assert.deepEqual(find([orphan]), [orphan]);
  assert.deepEqual(find([orphan], [21, 41], 41), [orphan]);
});
test('retained live generation and current replacement are preserved', () => {
  assert.deepEqual(find([orphan], [11, 21]), []);
  assert.deepEqual(find([orphan], [21], 21), []);
  assert.deepEqual(find([{ ...orphan, ownerProcessPid: 31 }]), []);
});
test('another agent, session, provider or unknown ownership is never reaped', () => {
  for (const change of [{ agentId: 'other' }, { sessionId: 'other' }, { provider: 'codex' },
    { ownerProcessPid: undefined }, { ownerProcessPid: 0 }, { pid: undefined }]) {
    assert.deepEqual(find([{ ...orphan, ...change } as typeof orphan]), []);
  }
});
test('exited, stopped, finalized and user-paused providers are not replacement targets', () => {
  assert.deepEqual(find([orphan], []), []);
  for (const change of [{ status: 'stopped' }, { finalized: true }, { pausedByUser: true }]) {
    assert.deepEqual(find([{ ...orphan, ...change }]), []);
  }
});

test('PID identity requires the Grok executable and exact native resume flag', () => {
  assert.equal(isBoundGrokCommand('/Users/admin/.grok/bin/grok -r native -p hello', 'native'), true);
  assert.equal(isBoundGrokCommand('/usr/bin/python -r native -p hello', 'native'), false);
  assert.equal(isBoundGrokCommand('/Users/admin/.grok/bin/grok -r other -p native', 'native'), false);
  assert.equal(isBoundGrokCommand('/Users/admin/.grok/bin/grok -p hello -r native', 'native'), false);
});

test('a reused PID born after the recorded invocation is rejected', () => {
  const birth = 'Fri Oct 02 07:00:00 2026';
  const recorded = Date.parse(birth);
  assert.equal(isMatchingProviderBirth(birth, recorded - 1000), true);
  assert.equal(isMatchingProviderBirth(birth, recorded - 60 * 60 * 1000), false);
  assert.equal(isMatchingProviderBirth('unknown', recorded), false);
});
