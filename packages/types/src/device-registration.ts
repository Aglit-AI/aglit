import type {
  EmployeeDeviceAssignment,
  RegisteredDeviceDescriptor,
} from './generated/runtime-api-types';

export type { EmployeeDeviceAssignment, RegisteredDeviceDescriptor };

/** Validate code-owned registrations before exposing or executing any assignment.
 * This is integrity validation; callers must still enforce workspace authorization.
 */
export function validateEmployeeDeviceRegistrations(
  devices: readonly RegisteredDeviceDescriptor[],
  assignments: readonly EmployeeDeviceAssignment[],
  employeeIds: readonly string[]
): void {
  const registered = new Map<string, RegisteredDeviceDescriptor>();
  const employees = new Set(employeeIds);
  if (employees.size !== employeeIds.length) throw new Error('Duplicate employee identity');
  for (const device of devices) {
    if (!device.deviceId?.trim() || !device.displayName?.trim()) {
      throw new Error('Registered devices require an identity and display name');
    }
    if (registered.has(device.deviceId)) throw new Error(`Duplicate device: ${device.deviceId}`);
    registered.set(device.deviceId, device);
  }
  const assigned = new Set<string>();
  const primaryLaptops = new Set<string>();
  for (const assignment of assignments) {
    if (!assignment.agentId?.trim()) throw new Error('Employee assignment requires an agent profile');
    if (!employees.has(assignment.employeeId)) {
      throw new Error(`Device assignment references unknown employee: ${assignment.employeeId}`);
    }
    if (assigned.has(assignment.employeeId)) {
      throw new Error(`Duplicate device assignment: ${assignment.employeeId}`);
    }
    assigned.add(assignment.employeeId);
    const primary = registered.get(assignment.primaryLaptopDeviceId);
    if (!primary || primary.kind !== 'laptop') {
      throw new Error(`Employee ${assignment.employeeId} requires a registered primary laptop`);
    }
    if (primaryLaptops.has(primary.deviceId)) {
      throw new Error(`Primary laptop assigned to multiple employees: ${primary.deviceId}`);
    }
    primaryLaptops.add(primary.deviceId);
    const selected = new Set([assignment.primaryLaptopDeviceId]);
    for (const deviceId of assignment.additionalDeviceIds) {
      if (!registered.has(deviceId)) throw new Error(`Unregistered assigned device: ${deviceId}`);
      if (selected.has(deviceId)) throw new Error(`Duplicate assigned device: ${deviceId}`);
      selected.add(deviceId);
    }
  }
  for (const employeeId of employees) {
    if (!assigned.has(employeeId)) {
      throw new Error(`Employee ${employeeId} requires a primary laptop assignment`);
    }
  }
}

/** The supplied assignment must come from the caller's authorized workspace. */
export function getEmployeeRegisteredDevices(
  devices: readonly RegisteredDeviceDescriptor[],
  assignment: EmployeeDeviceAssignment
): RegisteredDeviceDescriptor[] {
  const byId = new Map(devices.map(device => [device.deviceId, device]));
  return [assignment.primaryLaptopDeviceId, ...assignment.additionalDeviceIds].map(deviceId => {
    const device = byId.get(deviceId);
    if (!device) throw new Error(`Unregistered assigned device: ${deviceId}`);
    // Copy only the generated public contract. Never spread private registry
    // records: they can contain transport endpoints or device credentials.
    return {
      deviceId: device.deviceId,
      displayName: device.displayName,
      kind: device.kind,
      capabilities: [...device.capabilities],
      ...(device.platform ? { platform: device.platform } : {}),
      ...(device.icon ? { icon: device.icon } : {}),
      ...(device.availability ? { availability: device.availability } : {}),
    };
  });
}
