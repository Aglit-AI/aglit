import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getRoleToolActions } from './index';
test('both roles expose an explicitly configured actionless password tool', () => {
  for (const role of ['ic','manager'] as const) {
    assert.equal(getRoleToolActions(role, 'p1_passwords'), null);
    assert.deepEqual(getRoleToolActions(role, 'p1_unknown'), []);
    assert.equal(getRoleToolActions(role, 'custom_web_google_sheets'), null);
    assert.ok(getRoleToolActions(role, 'p1_file')?.includes('view'));
  }
});
