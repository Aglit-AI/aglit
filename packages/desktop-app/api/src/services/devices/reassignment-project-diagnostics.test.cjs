const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  ReassignmentProjectAccessError,
  reportUnexpectedDelegatedProjectError,
} = require('./reassignment-project-diagnostics.ts');

test('unexpected delegated project failures retain the original error only in the receiver log', ({ mock }) => {
  const log = mock.method(console, 'error', () => {});
  const original = new TypeError('internal mount worker path');
  const accessError = new ReassignmentProjectAccessError(original);

  const accessMessage = reportUnexpectedDelegatedProjectError('project-id', accessError);
  assert.match(accessMessage, /Open it in Sync on the receiver/);
  assert.doesNotMatch(accessMessage, /internal mount worker path/);
  assert.equal(log.mock.calls[0].arguments[1].error.cause, original);

  const registrationMessage = reportUnexpectedDelegatedProjectError('project-id', original);
  assert.match(registrationMessage, /signed in and can list projects in Sync/);
  assert.doesNotMatch(registrationMessage, /internal mount worker path/);
  assert.deepEqual(log.mock.calls[1].arguments[1], { projectId: 'project-id', error: original });
});
