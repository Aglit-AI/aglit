import assert from 'node:assert/strict';
import test from 'node:test';

import { runAnywhereAccessSessionRepair } from './anywhereAccessSessionRepair';

test('preserves the Voice startup reason through successful key bootstrap', async () => {
  const reasons: Array<string | undefined> = [];
  let repairCalls = 0;
  const repaired = await runAnywhereAccessSessionRepair(
    {
      bootstrapKeys: async (reason?: string) => {
        reasons.push(reason);
        return true;
      },
      repairSessionAuth: async () => {
        repairCalls += 1;
        return true;
      },
    },
    'voice_start'
  );
  assert.equal(repaired, true);
  assert.deepEqual(reasons, ['voice_start']);
  assert.equal(repairCalls, 0);
});

test('stops after Anywhere Access key bootstrap succeeds', async () => {
  let repairCalls = 0;
  const bindings = {
    bootstrapKeys: async () => true,
    repairSessionAuth: async () => {
      repairCalls += 1;
      return true;
    },
  };

  assert.equal(await runAnywhereAccessSessionRepair(bindings, 'missing_session'), true);
  assert.equal(repairCalls, 0);
});

test('falls back to Anywhere Access session repair when bootstrap is incomplete', async () => {
  const reasons: Array<string | undefined> = [];
  const bindings = {
    bootstrapKeys: async () => false,
    repairSessionAuth: async reason => {
      reasons.push(reason);
      return true;
    },
  };

  assert.equal(await runAnywhereAccessSessionRepair(bindings, 'encryption_required'), true);
  assert.deepEqual(reasons, ['encryption_required']);
});

test('reports failure when neither key bootstrap nor session repair succeeds', async () => {
  assert.equal(
    await runAnywhereAccessSessionRepair({
      bootstrapKeys: async () => false,
      repairSessionAuth: async () => false,
    }),
    false
  );
});
