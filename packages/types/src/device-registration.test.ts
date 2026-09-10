import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getEmployeeRegisteredDevices,
  validateEmployeeDeviceRegistrations,
  type EmployeeDeviceAssignment,
  type RegisteredDeviceDescriptor,
} from './device-registration';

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
    /Duplicate device assignment/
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
