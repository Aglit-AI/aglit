import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import {
  selectEmployeeTeamAssignments,
  isEmployeeTaskDiscoveryAuthorized,
  isEmployeeTaskDelegationAuthorized,
  isEmployeePeerCoordinationAuthorized,
  employeeTeamPublicKeys,
} from './employee-task-delegation';

const assignments = [
  ['mike', undefined],
  ['agle', 'mike'],
  ['eglit', 'mike'],
  ['miki', 'mike'],
  ['milly', undefined],
  ['brian', 'milly'],
  ['iris', 'milly'],
].map(([name, manager]) => ({
  employeeId: name!,
  agentId: `${name}-agent`,
  primaryLaptopDeviceId: `${name}-device`,
  primaryLaptopPublicKey: generateKeyPairSync('ed25519')
    .publicKey.export({ type: 'spki', format: 'pem' })
    .toString(),
  additionalDeviceIds: [],
  ...(manager ? { managerEmployeeId: manager } : {}),
}));
const teams = [
  { managerDeviceId: 'mike-device', icDeviceIds: ['agle-device', 'eglit-device', 'miki-device'] },
  { managerDeviceId: 'milly-device', icDeviceIds: ['brian-device', 'iris-device'] },
];
const scopeFor = (source: (typeof assignments)[number], target: typeof source) => ({
  version: 1 as const,
  managerEmployeeId: 'untrusted-claimed-manager',
  employeeId: target.employeeId,
  sourceDeviceId: source.primaryLaptopDeviceId,
  targetDeviceId: target.primaryLaptopDeviceId,
  workspaceId: 'shared-aglit-workspace',
  agentId: target.agentId,
  originSessionId: 'source-session',
  employeeTaskId: 'existing-task',
  requestId: 'request-id',
});

test('each squad sees only its own roster and enrolled signing keys', () => {
  for (const source of assignments) {
    const expected =
      source.employeeId === 'milly' || source.managerEmployeeId === 'milly'
        ? ['milly', 'brian', 'iris']
        : ['mike', 'agle', 'eglit', 'miki'];
    const roster = selectEmployeeTeamAssignments(assignments, teams, source.primaryLaptopDeviceId);
    assert.deepEqual(
      roster.map(entry => entry.employeeId),
      expected
    );
    assert.deepEqual(
      [...employeeTeamPublicKeys(roster).keys()],
      expected.map(id => `${id}-device`)
    );
  }
});

test('same-squad reads and controls survive; all cross-squad pairs are denied in both directions', () => {
  for (const source of assignments) {
    const roster = selectEmployeeTeamAssignments(assignments, teams, source.primaryLaptopDeviceId);
    for (const target of assignments) {
      const scope = scopeFor(source, target);
      const sameSquad = roster.some(entry => entry.employeeId === target.employeeId);
      assert.equal(isEmployeeTaskDiscoveryAuthorized(scope, roster), sameSquad);
      if (source === target) continue;
      assert.equal(isEmployeeTaskDelegationAuthorized(scope, roster), sameSquad);
      for (const action of ['create', 'continue', 'get', 'run', 'update', 'cancel', 'capacity']) {
        assert.equal(
          isEmployeePeerCoordinationAuthorized(scope, roster, undefined, action),
          sameSquad,
          `${source.employeeId} -> ${target.employeeId}: ${action}`
        );
      }
    }
  }
});

test('explicit squad membership is independent of reporting lines or claimed manager', () => {
  const changedReportingLines = assignments.map(entry => ({
    ...entry,
    managerEmployeeId: 'milly',
  }));
  const roster = selectEmployeeTeamAssignments(changedReportingLines, teams, 'agle-device');
  assert.deepEqual(
    roster.map(entry => entry.employeeId),
    ['mike', 'agle', 'eglit', 'miki']
  );
  assert.equal(
    isEmployeeTaskDelegationAuthorized(scopeFor(assignments[1], assignments[4]), roster),
    false
  );
});

test('unknown, missing, duplicate and overlapping squad memberships fail closed', () => {
  const select = (roster = assignments, membership = teams, source = 'agle-device') =>
    selectEmployeeTeamAssignments(roster, membership, source);
  assert.deepEqual(select(assignments, teams, 'unknown-device'), []);
  assert.deepEqual(select(assignments, [], 'agle-device'), []);
  assert.deepEqual(select(assignments, teams, ''), []);
  assert.deepEqual(select([...assignments, assignments[1]]), []);
  assert.deepEqual(select(assignments.filter(entry => entry.employeeId !== 'miki')), []);
  assert.deepEqual(select(assignments, [...teams, teams[0]]), []);
  assert.deepEqual(
    select(assignments, [teams[0], { ...teams[1], icDeviceIds: ['miki-device'] }]),
    []
  );
  assert.deepEqual(
    select(assignments, [{ ...teams[0], icDeviceIds: ['agle-device', 'agle-device'] }]),
    []
  );
});
