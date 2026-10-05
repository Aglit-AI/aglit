'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseEmployeeTaskDiscoveryRequest,
  isEmployeeTaskDiscoveryAuthorized,
  isEmployeeTaskDelegationAuthorized,
  isEmployeePeerCoordinationAuthorized,
} = require('./employee-task-delegation.ts');
const assignments = [
  { employeeId: 'manager', agentId: 'manager-agent', primaryLaptopDeviceId: 'manager-device' },
  {
    employeeId: 'agle',
    managerEmployeeId: 'manager',
    agentId: 'agle-agent',
    primaryLaptopDeviceId: 'agle-device',
  },
  {
    employeeId: 'peer',
    managerEmployeeId: 'manager',
    agentId: 'peer-agent',
    primaryLaptopDeviceId: 'peer-device',
  },
  {
    employeeId: 'report',
    managerEmployeeId: 'agle',
    agentId: 'report-agent',
    primaryLaptopDeviceId: 'report-device',
  },
  {
    employeeId: 'outsider',
    managerEmployeeId: 'other-manager',
    agentId: 'outsider-agent',
    primaryLaptopDeviceId: 'outsider-device',
  },
];
const catalog = {
  devices: assignments.map(owner => ({
    descriptor: { deviceId: owner.primaryLaptopDeviceId, kind: 'laptop' },
    workspaceIds: ['squad'],
  })),
};
function scope(sourceId, targetId) {
  const source = assignments.find(owner => owner.employeeId === sourceId);
  const target = assignments.find(owner => owner.employeeId === targetId);
  return {
    version: 1,
    managerEmployeeId: source.managerEmployeeId ?? source.employeeId,
    employeeId: target.employeeId,
    sourceDeviceId: source.primaryLaptopDeviceId,
    targetDeviceId: target.primaryLaptopDeviceId,
    agentId: target.agentId,
    workspaceId: 'squad',
    requestId: 'request1',
  };
}

test('registered self, manager, siblings and direct reports can discover without receipts', () => {
  for (const target of ['agle', 'manager', 'peer', 'report'])
    assert.equal(
      isEmployeeTaskDiscoveryAuthorized(scope('agle', target), assignments, catalog),
      true,
      target
    );
  assert.equal(
    isEmployeeTaskDiscoveryAuthorized(scope('manager', 'agle'), assignments, catalog),
    true
  );
  assert.equal(
    isEmployeeTaskDiscoveryAuthorized(scope('agle', 'outsider'), assignments, catalog),
    true
  );
  assert.equal(
    isEmployeeTaskDiscoveryAuthorized(scope('peer', 'report'), assignments, catalog),
    true
  );
});

test('revocation, ambiguous assignments and claimed owner/device/workspace fail closed', () => {
  const original = scope('agle', 'peer');
  for (const changed of [
    { ...original, employeeId: 'outsider' },
    { ...original, agentId: 'manager-agent' },
    { ...original, sourceDeviceId: 'unknown' },
    { ...original, targetDeviceId: 'manager-device' },
    { ...original, managerEmployeeId: 'other-manager' },
    { ...original, workspaceId: 'foreign' },
  ])
    assert.equal(isEmployeeTaskDiscoveryAuthorized(changed, assignments, catalog), false);
  assert.equal(
    isEmployeeTaskDiscoveryAuthorized(
      original,
      assignments.filter(owner => owner.employeeId !== 'peer'),
      catalog
    ),
    false
  );
  assert.equal(
    isEmployeeTaskDiscoveryAuthorized(original, [...assignments, assignments[1]], catalog),
    false
  );
  const revoked = assignments.map(owner =>
    owner.employeeId === 'peer' ? { ...owner, managerEmployeeId: 'other-manager' } : owner
  );
  assert.equal(isEmployeeTaskDiscoveryAuthorized(original, revoked, catalog), true);
  const unregistered = {
    devices: catalog.devices.filter(entry => entry.descriptor.deviceId !== 'peer-device'),
  };
  assert.equal(isEmployeeTaskDiscoveryAuthorized(original, assignments, unregistered), false);
});

test('discovery never grants peer manager controls', () => {
  const peer = scope('agle', 'peer');
  assert.equal(isEmployeeTaskDiscoveryAuthorized(peer, assignments, catalog), true);
  assert.equal(isEmployeeTaskDelegationAuthorized(peer, assignments, catalog), false);
  for (const action of ['update', 'run', 'cancel', 'resume', 'pause_until'])
    assert.equal(isEmployeePeerCoordinationAuthorized(peer, assignments, catalog, action), false);
});

test('strict query/envelope parser rejects unknown fields before dispatch', () => {
  const request = {
    method: 'employee/tasks',
    delegation: scope('agle', 'peer'),
    query: { search: 'AGLI-2605', limit: 1 },
  };
  assert.deepEqual(parseEmployeeTaskDiscoveryRequest(request), request);
  for (const value of [
    { ...request, params: {} },
    { ...request, delegation: { ...request.delegation, role: 'manager' } },
    { ...request, query: { task_id: 'claimed' } },
    { ...request, query: { limit: '1' } },
    { ...request, query: { limit: 101 } },
    { ...request, query: { limit: 1.5 } },
    { ...request, query: { search: ' ' } },
    { ...request, query: { cursor: 'x'.repeat(2049) } },
    { ...request, query: { current_only: true, cursor: 'claimed' } },
    { ...request, query: { current_only: 'true' } },
    { ...request, query: { status: 'unknown' } },
    { ...request, query: { status: ['active'] } },
  ])
    assert.throws(() => parseEmployeeTaskDiscoveryRequest(value));
});
