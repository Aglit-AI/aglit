'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isClosedSourcePreflight } = require('./device-pipeline-source-preflight.cjs');

test('source edit rejection closes only a command that never reached native admission', () => {
  const receipt = {
    kind: 'command',
    reason: 'Reusable Pipeline source has authored edits; preserved',
    status: 'interrupted',
    closureConfirmed: false,
    executionStarted: false,
    preparationStartedAt: '2026-11-11T22:42:20.707Z',
    completedAt: '2026-11-11T22:42:24.587Z',
  };

  assert.equal(isClosedSourcePreflight(receipt), true);
  assert.equal(isClosedSourcePreflight({ ...receipt, executionStarted: true }), false);
  assert.equal(isClosedSourcePreflight({ ...receipt, attemptDirectory: '/original/attempt' }), false);
  assert.equal(isClosedSourcePreflight({ ...receipt, token: 'original-launch' }), false);
  assert.equal(isClosedSourcePreflight({ ...receipt, reason: 'Unrecognized preflight failure' }), false);
});
