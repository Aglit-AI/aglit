import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const modulePath = require.resolve('./employee-task-principal');

test('retained and reloaded handlers share authenticated request identity, never body claims', () => {
  const retained = require(modulePath);
  const delegation = { employeeTaskId: 'existing-delegated-task' };
  const authenticated = { employeeTaskDelegation: delegation };
  retained.authenticatedEmployeeRequests.add(authenticated);

  delete require.cache[modulePath];
  const reloaded = require(modulePath);
  assert.equal(reloaded.getAuthenticatedEmployeeTaskDelegation(authenticated), delegation);
  assert.equal(reloaded.authenticatedEmployeeRequests, retained.authenticatedEmployeeRequests);

  const newerRequest = { employeeTaskDelegation: delegation };
  reloaded.authenticatedEmployeeRequests.add(newerRequest);
  assert.equal(retained.getAuthenticatedEmployeeTaskDelegation(newerRequest), delegation);

  const forged = { employeeTaskDelegation: delegation, employeeTaskReport: delegation };
  assert.equal(reloaded.hasAuthenticatedEmployeeTaskDelegation(forged), false);
  assert.equal(reloaded.getAuthenticatedEmployeeTaskDelegation(forged), undefined);
  assert.equal(retained.getAuthenticatedEmployeeTaskReport(forged), undefined);
});
