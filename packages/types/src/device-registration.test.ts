import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getEmployeeDesktopLabel,
  getEmployeeRegisteredDevices,
  validateEmployeeDeviceRegistrations,
  normalizeRegisteredDeviceCatalog,
  type EmployeeDeviceAssignment,
  type RegisteredDeviceDescriptor,
} from './device-registration';

test('desktop stream presentation follows canonical employee and platform metadata', () => {
  assert.equal(getEmployeeDesktopLabel('Mike', 'mac'), 'Mike’s Mac');
  assert.equal(getEmployeeDesktopLabel('Eglit', 'win'), 'Eglit’s Windows PC');
  assert.equal(getEmployeeDesktopLabel('Agent', undefined), 'Agent’s computer');
});

const devices: RegisteredDeviceDescriptor[] = [
  {
    deviceId: 'laptop',
    displayName: 'Work laptop',
    kind: 'laptop',
    capabilities: ['screen_view', 'pointer_input', 'terminal'],
  },
  {
    deviceId: 'phone',
    displayName: 'Work phone',
    kind: 'phone',
    platform: 'ios',
    capabilities: ['screen_view', 'pointer_input'],
  },
  { deviceId: 'printer', displayName: 'Office printer', kind: 'printer', capabilities: ['print'] },
];
const assignment: EmployeeDeviceAssignment = {
  employeeId: 'employee',
  agentId: 'agent-profile',
  primaryLaptopDeviceId: 'laptop',
  additionalDeviceIds: ['phone', 'printer'],
};

test('devices have one team workspace and peripheral hosts share that workspace', () => {
  const catalog = {
    devices: devices.map(descriptor => ({ descriptor, workspaceIds: ['team-workspace'] })),
    runtimeRegistrations: [
      {
        deviceId: 'phone',
        availability: 'online',
        connection: {
          transport: 'ios_bridge',
          hostDeviceId: 'laptop',
          udid: 'phone-udid',
          bridgeUrl: 'http://127.0.0.1:8080',
        },
      },
    ],
  };
  assert.equal(normalizeRegisteredDeviceCatalog(catalog).devices.length, 3);
  for (const workspaceIds of [[], ['team-workspace', 'another-workspace']]) {
    assert.throws(
      () =>
        normalizeRegisteredDeviceCatalog({
          ...catalog,
          devices: [{ descriptor: devices[0], workspaceIds }],
        }),
      /exactly one workspace/
    );
  }
  assert.throws(
    () =>
      normalizeRegisteredDeviceCatalog({
        ...catalog,
        devices: catalog.devices.map(entry =>
          entry.descriptor.deviceId === 'phone'
            ? { ...entry, workspaceIds: ['another-team'] }
            : entry
        ),
      }),
    /same workspace scope/
  );
});

test('every employee needs a registered laptop; peripherals remain optional', () => {
  validateEmployeeDeviceRegistrations(devices, [assignment], ['employee']);
  validateEmployeeDeviceRegistrations(
    devices,
    [{ ...assignment, additionalDeviceIds: [] }],
    ['employee']
  );
  assert.throws(
    () => validateEmployeeDeviceRegistrations(devices, [], ['employee']),
    /primary laptop/
  );
  assert.throws(
    () =>
      validateEmployeeDeviceRegistrations(
        devices,
        [{ ...assignment, primaryLaptopDeviceId: 'phone' }],
        ['employee']
      ),
    /primary laptop/
  );
  assert.throws(
    () =>
      validateEmployeeDeviceRegistrations(
        devices,
        [{ ...assignment, primaryLaptopDeviceId: 'missing' }],
        ['employee']
      ),
    /primary laptop/
  );
});

test('registration rejects dangling, duplicate, and unknown-employee assignments', () => {
  assert.throws(
    () => validateEmployeeDeviceRegistrations([...devices, devices[0]], [assignment], ['employee']),
    /Duplicate device/
  );
  assert.throws(
    () => validateEmployeeDeviceRegistrations(devices, [assignment, assignment], ['employee']),
    /Duplicate employee identity/
  );
  assert.throws(
    () => validateEmployeeDeviceRegistrations(devices, [assignment], []),
    /unknown employee/
  );
  for (const additionalDeviceIds of [['missing'], ['phone', 'phone'], ['laptop']]) {
    assert.throws(() =>
      validateEmployeeDeviceRegistrations(
        devices,
        [{ ...assignment, additionalDeviceIds }],
        ['employee']
      )
    );
  }
});

test('employee projection includes only assigned devices and never private transport data', () => {
  const privateDevices = devices.map(device => ({
    ...device,
    transport: 'private-host',
    capabilityLabels: ['private-host action'],
    credential: 'private-value',
  }));
  const output = getEmployeeRegisteredDevices(privateDevices, {
    ...assignment,
    additionalDeviceIds: ['printer'],
  });
  assert.deepEqual(
    output.map(device => device.deviceId),
    ['laptop', 'printer']
  );
  assert.equal(JSON.stringify(output).includes('private'), false);
  assert.deepEqual(output[1].capabilities, ['print']);
  assert.deepEqual(output[1].capabilityLabels, ['Print']);
});
