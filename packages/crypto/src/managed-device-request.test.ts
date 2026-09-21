import assert from 'node:assert/strict';
import test from 'node:test';

import { managedDeviceErrorMessage } from './managed-device-request';

test('managed device errors retain nested JSON-RPC messages', () => {
  assert.equal(
    managedDeviceErrorMessage({ error: { code: -32000, message: 'Exact create failure' } }),
    'Exact create failure'
  );
  assert.equal(managedDeviceErrorMessage({ message: 'Top-level failure' }), 'Top-level failure');
  assert.equal(managedDeviceErrorMessage({ error: { code: -32000 } }), 'unknown error');
  assert.equal(
    managedDeviceErrorMessage({
      error: {
        code: -32602,
        message: 'Invalid arguments for p1_task',
        data: { unknownFields: ['$.delegation_message'] },
      },
    }),
    'Invalid arguments for p1_task: {"unknownFields":["$.delegation_message"]}'
  );
});
