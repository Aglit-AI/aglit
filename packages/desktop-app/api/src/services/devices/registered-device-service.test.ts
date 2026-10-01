import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveEmployeeDeviceInventory, resolveAssignedDeviceConnection, selectEmployeeDirectoryAssignments, selectEmployeeInventoryAssignments } from './registered-device-service';
const workspace = { slug: 'example', workspaceId: 'workspace', remoteAccessAllowedEmailPatterns: ['allen@aglit.ai'] };
const legacyRegistry = [{
  employeeId: 'employee', deviceId: 'laptop', deviceName: 'Employee', platform: 'mac',
  remoteAccessAllowedEmailPatterns: ['allen@aglit.ai'], workspaces: [workspace],
  registeredDevices: [{ deviceId: 'phone', displayName: 'Phone', kind: 'phone', platform: 'ios', capabilities: ['screen_view'], connection: { bridgeUrl: 'private', passcode: 'private' } }],
}];
const registry = {
  devices: [
    { descriptor: { deviceId: 'laptop', displayName: 'Laptop', kind: 'laptop', platform: 'mac', capabilities: ['screen_view'] }, workspaceIds: ['workspace'] },
    { descriptor: legacyRegistry[0].registeredDevices[0], workspaceIds: ['workspace'] },
    { descriptor: { deviceId: 'printer', displayName: 'Printer', kind: 'printer', capabilities: ['print'] }, workspaceIds: ['workspace'] },
  ],
  runtimeRegistrations: [
    { deviceId: 'laptop', availability: 'online', connection: { transport: 'desktop', hostDeviceId: 'laptop' } },
    { deviceId: 'phone', availability: 'online', connection: { transport: 'ios_bridge', hostDeviceId: 'laptop', udid: 'native-phone', bridgeUrl: 'http://private/' } },
  ],
};
const assignments = [{ employeeId: 'employee', agentId: 'agent', primaryLaptopDeviceId: 'laptop', additionalDeviceIds: ['phone'] }];
const scope = { workspaceId: 'workspace', agentId: 'agent', primaryLaptopDeviceId: 'laptop' };
test('inventory binds employee, laptop, workspace, and exact assigned devices without exposing transports', () => {
 const result = resolveEmployeeDeviceInventory(registry, assignments, scope);
 assert.deepEqual(result.devices.map(device => device.deviceId), ['laptop', 'phone']);
 assert.equal(JSON.stringify(result).includes('private'), false);
 for (const overrides of [{workspaceId:'other'}, {agentId:'other'}, {primaryLaptopDeviceId:'other'}]) {
  assert.throws(() => resolveEmployeeDeviceInventory(registry, assignments, {...scope,...overrides}));
 }
 assert.throws(() => resolveEmployeeDeviceInventory(registry, [{...assignments[0],additionalDeviceIds:['unregistered']}], scope), /Unregistered/);
});

test('inventory rejects duplicate identities and cross-workspace device assignments', () => {
  assert.throws(() => resolveEmployeeDeviceInventory({
    ...registry, devices: [...registry.devices, registry.devices[0]],
  }, assignments, scope), /Duplicate registered device/);
  assert.throws(() => resolveEmployeeDeviceInventory({
    ...registry, devices: registry.devices.map(device => ({
      ...device, workspaceIds: ['other'],
    })),
  }, assignments, scope), /primary laptop/);
  assert.throws(() => resolveEmployeeDeviceInventory(registry, [
    ...assignments, { ...assignments[0], employeeId: 'second' },
  ], scope), /multiple employees/);
  assert.throws(() => resolveEmployeeDeviceInventory(registry, [], scope), /no matching/);
});

test('directory validates visible employees and their manager chain without unrelated teams', () => {
  const organizationAssignments = [
    { employeeId: 'owner', agentId: 'owner-agent', primaryLaptopDeviceId: 'owner-laptop', additionalDeviceIds: [] },
    { ...assignments[0], managerEmployeeId: 'owner' },
    { employeeId: 'other-team', agentId: 'other-agent', primaryLaptopDeviceId: 'unregistered-laptop', additionalDeviceIds: [] },
  ];
  const organizationRegistry = {
    ...registry,
    devices: [
      ...registry.devices,
      { descriptor: { deviceId: 'owner-laptop', displayName: 'Owner', kind: 'laptop', capabilities: ['screen_view'] }, workspaceIds: ['workspace'] },
    ],
  };
  const directoryAssignments = selectEmployeeDirectoryAssignments(organizationAssignments, ['employee']);
  assert.deepEqual(directoryAssignments.map(entry => entry.employeeId), ['owner', 'employee']);
  assert.deepEqual(
    selectEmployeeDirectoryAssignments(organizationAssignments, ['owner', 'employee']).map(entry => entry.employeeId),
    ['owner', 'employee']
  );
  assert.deepEqual(
    resolveEmployeeDeviceInventory(organizationRegistry, directoryAssignments, scope).devices.map(device => device.deviceId),
    ['laptop', 'phone']
  );
  assert.throws(() => resolveEmployeeDeviceInventory(organizationRegistry, organizationAssignments, scope), /registered primary laptop/);
  const scoped = selectEmployeeInventoryAssignments(organizationAssignments, scope);
  assert.deepEqual(scoped.map(entry => entry.employeeId), ['owner', 'employee']);
  assert.deepEqual(
    resolveEmployeeDeviceInventory(organizationRegistry, scoped, scope).devices.map(device => device.deviceId),
    ['laptop', 'phone']
  );
  assert.equal(
    resolveAssignedDeviceConnection(
      organizationRegistry, organizationAssignments, scope, 'phone', 'screen_view', 'laptop'
    ).transport,
    'ios_bridge'
  );
  assert.throws(() => resolveEmployeeDeviceInventory(registry, scoped, scope), /registered primary laptop/);
  assert.throws(() => selectEmployeeInventoryAssignments(organizationAssignments, {
    ...scope, primaryLaptopDeviceId: 'other-laptop',
  }), /no unique/);
  assert.throws(() => selectEmployeeInventoryAssignments([
    ...organizationAssignments, { ...assignments[0], employeeId: 'duplicate' },
  ], scope), /no unique/);
  assert.throws(() => selectEmployeeInventoryAssignments([
    ...organizationAssignments,
    { ...assignments[0], employeeId: 'duplicate', primaryLaptopDeviceId: 'another-laptop' },
  ], scope), /no unique/);
});

test('workspace assignment can change employee identity without changing device identity', () => {
  const result = resolveEmployeeDeviceInventory(registry, [{
    ...assignments[0], employeeId: 'replacement-employee', privateNote: 'private',
  }] as typeof assignments, scope);
  assert.equal(result.assignment.employeeId, 'replacement-employee');
  assert.equal(result.assignment.primaryLaptopDeviceId, 'laptop');
  assert.equal(JSON.stringify(result).includes('private'), false);
  assert.equal(result.devices[1].availability, 'online');
});

test('native actions require assignment, capability, and the exact host registration', () => {
  const connection = resolveAssignedDeviceConnection(registry, assignments, scope, 'phone', 'screen_view', 'laptop');
  assert.equal(connection.transport, 'ios_bridge');
  assert.throws(() => resolveAssignedDeviceConnection(registry, assignments, scope, 'printer', 'print', 'laptop'), /does not support/);
  assert.throws(() => resolveAssignedDeviceConnection(registry, assignments, scope, 'phone', 'text_input', 'laptop'), /does not support/);
  assert.throws(() => resolveAssignedDeviceConnection(registry, assignments, scope, 'phone', 'screen_view', 'other'), /unavailable/);
  const offline = { ...registry, runtimeRegistrations: registry.runtimeRegistrations.map(runtime => ({ ...runtime, availability: 'offline' })) };
  assert.throws(() => resolveAssignedDeviceConnection(offline, assignments, scope, 'phone', 'screen_view', 'laptop'), /unavailable/);
});

test('printing-only devices remain assignable without acquiring a screen or runtime connection', () => {
  const result = resolveEmployeeDeviceInventory(registry, [{
    ...assignments[0], additionalDeviceIds: ['printer'],
  }], scope);
  assert.deepEqual(result.devices[1].capabilities, ['print']);
  assert.equal(result.devices[1].availability, 'unknown');
});
