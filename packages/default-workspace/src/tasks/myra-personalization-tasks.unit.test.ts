import assert from 'node:assert/strict';
import test from 'node:test';

import * as taskDefinitions from './myra-personalization-tasks';

test('default workspace does not define automatic personalization tasks', () => {
  assert.deepEqual(Object.keys(taskDefinitions), ['DEFAULT_WORKSPACE_TASKS']);
  assert.deepEqual(taskDefinitions.DEFAULT_WORKSPACE_TASKS, []);
});
