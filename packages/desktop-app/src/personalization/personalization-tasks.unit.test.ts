import assert from 'node:assert/strict';
import test from 'node:test';

import * as personalizationTasks from './personalization-tasks';

test('desktop personalization module exposes no automatic task lifecycle', () => {
  assert.deepEqual(Object.keys(personalizationTasks), ['MYRA_PERSONALIZATION_AGENT_ID']);
  assert.equal(personalizationTasks.MYRA_PERSONALIZATION_AGENT_ID, 'myra-personalization');
});
