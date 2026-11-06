import {
  getEmployeeRegisteredDevices,
  validateEmployeeDeviceRegistrations,
  type EmployeeDeviceAssignment,
  type RegisteredDeviceDescriptor,
} from '@aglit-ai/types/device-registration';
import {
  normalizeRegisteredDeviceCatalog,
  type RegisteredDeviceConnection,
} from '@aglit-ai/types/device-registration';

import { getObservedRegisteredDeviceAvailability } from './registered-device-availability';

export interface RegisteredDeviceScope {
  workspaceId: string;
  agentId: string;
  primaryLaptopDeviceId: string;
}

export interface EmployeeDeviceInventory {
  assignment: EmployeeDeviceAssignment;
  devices: RegisteredDeviceDescriptor[];
}

export function selectEmployeeDirectoryAssignments(
  assignments: readonly EmployeeDeviceAssignment[],
  visibleEmployeeIds: readonly string[]
): EmployeeDeviceAssignment[] {
  const byId = new Map(assignments.map(assignment => [assignment.employeeId, assignment]));
  const selected = new Set(visibleEmployeeIds);
  for (const employeeId of visibleEmployeeIds) {
    const visited = new Set<string>();
    let managerId = byId.get(employeeId)?.managerEmployeeId;
    while (managerId && !visited.has(managerId)) {
      visited.add(managerId);
      selected.add(managerId);
      managerId = byId.get(managerId)?.managerEmployeeId;
    }
  }
  return assignments.filter(assignment => selected.has(assignment.employeeId));
}

export function selectEmployeeInventoryAssignments(
  assignments: readonly EmployeeDeviceAssignment[],
  scope: RegisteredDeviceScope
): EmployeeDeviceAssignment[] {
  const matches = assignments.filter(
    assignment => assignment.agentId === scope.agentId
  );
  if (matches.length !== 1 || matches[0].primaryLaptopDeviceId !== undefined && matches[0].primaryLaptopDeviceId !== scope.primaryLaptopDeviceId) {
    throw new Error('This employee has no unique code-owned device assignment');
  }
  return selectEmployeeDirectoryAssignments(assignments, [matches[0].employeeId]);
}

/** Resolve native routing only after consolidated authorization and explicit assignment checks.
 * The result is private runtime data, never a public API response.
 */
export function resolveAssignedDeviceConnection(
  rawRegistry: unknown,
  assignments: readonly EmployeeDeviceAssignment[],
  scope: RegisteredDeviceScope,
  targetDeviceId: string,
  capability: RegisteredDeviceDescriptor['capabilities'][number],
  runtimeHostDeviceId: string
): RegisteredDeviceConnection {
  const inventory = resolveEmployeeDeviceInventory(
    rawRegistry,
    selectEmployeeInventoryAssignments(assignments, scope),
    scope
  );
  const selected = inventory.devices.find(device => device.deviceId === targetDeviceId);
  if (!selected || !selected.capabilities.includes(capability)) {
    throw new Error('The assigned device does not support this action');
  }
  const registration = normalizeRegisteredDeviceCatalog(rawRegistry).runtimeRegistrations
    .find(runtime => runtime.deviceId === targetDeviceId);
  if (!registration || registration.availability === 'offline' ||
      registration.connection.hostDeviceId !== runtimeHostDeviceId) {
    throw new Error('The assigned device is unavailable on this runtime');
  }
  return registration.connection;
}

/** Call only after consolidated request authorization. Native connection data never leaves this service. */
export function resolveEmployeeDeviceInventory(
  rawRegistry: unknown,
  assignments: readonly EmployeeDeviceAssignment[],
  scope: RegisteredDeviceScope
): EmployeeDeviceInventory {
  if (!scope.workspaceId || !scope.agentId || !scope.primaryLaptopDeviceId) {
    throw new Error('Explicit workspace, employee agent, and primary laptop scope are required');
  }
  const registry = normalizeRegisteredDeviceCatalog(rawRegistry);
  const catalog = registry.devices
    .filter(device => device.workspaceIds.includes(scope.workspaceId))
    .map(device => {
      const runtime = registry.runtimeRegistrations.find(entry =>
        entry.deviceId === device.descriptor.deviceId);
      return {
        ...device.descriptor,
        availability: runtime?.availability === 'offline' ? 'offline' as const :
          (runtime && getObservedRegisteredDeviceAvailability(runtime.deviceId, runtime.connection)) ??
          runtime?.availability ?? 'unknown' as const,
      };
    });
  validateEmployeeDeviceRegistrations(catalog, assignments, assignments.map(entry => entry.employeeId));
  const matches = assignments.filter(candidate => candidate.agentId === scope.agentId);
  const assignment = matches.length === 1 ? matches[0] : undefined;
  if (!assignment || assignment.primaryLaptopDeviceId !== undefined &&
      assignment.primaryLaptopDeviceId !== scope.primaryLaptopDeviceId)
    throw new Error('This employee has no matching code-owned device assignment');
  // A peripheral-only employee has no implied computer ownership. Its private
  // adapter registrations must independently belong to this authenticated host.
  if (assignment.additionalDeviceIds.some(deviceId => registry.runtimeRegistrations
      .find(row => row.deviceId === deviceId)?.connection.hostDeviceId !== scope.primaryLaptopDeviceId))
    throw new Error('Assigned peripherals require their original control host');
  // Assignments are a public contract too; never forward extra stored/source fields.
  return {
    assignment: {
      employeeId: assignment.employeeId,
      agentId: assignment.agentId,
      ...(assignment.primaryLaptopDeviceId ? {primaryLaptopDeviceId: assignment.primaryLaptopDeviceId} : {}),
      additionalDeviceIds: [...assignment.additionalDeviceIds],
    },
    devices: getEmployeeRegisteredDevices(catalog, assignment),
  };
}
