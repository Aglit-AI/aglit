import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GOOGLE_WORKSPACE_TOOL_IDS,
  IC_TOOL_ACTIONS,
  MANAGER_TOOL_ACTIONS,
  getRoleToolActions,
} from './index';
test('both roles expose an explicitly configured actionless password tool', () => {
  for (const role of ['ic', 'manager'] as const) {
    assert.equal(getRoleToolActions(role, 'p1_passwords'), null);
    assert.deepEqual(getRoleToolActions(role, 'p1_unknown'), []);
    assert.equal(getRoleToolActions(role, 'custom_web_google_sheets'), null);
    assert.ok(getRoleToolActions(role, 'p1_file')?.includes('view'));
  }
});

test('Google workspace tools are in both employee role defaults', () => {
  for (const toolId of GOOGLE_WORKSPACE_TOOL_IDS) {
    assert.ok(Object.prototype.hasOwnProperty.call(IC_TOOL_ACTIONS, toolId));
    assert.ok(Object.prototype.hasOwnProperty.call(MANAGER_TOOL_ACTIONS, toolId));
    assert.equal(getRoleToolActions('ic', toolId), null);
    assert.equal(getRoleToolActions('manager', toolId), null);
  }
});
