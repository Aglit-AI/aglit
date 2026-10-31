import generatedWorkspaces from '../../../pipeline-app/data/generated-enterprise-workspaces.json';
import managedRegistry from '../../../pipeline-app/data/managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';

type WorkspaceTeams = {
  deviceAssignments?: Array<{ employeeId: string; agentId: string; primaryLaptopDeviceId: string }>;
 retiredEmployeeDeviceIds?: string[] };
const workspaces = generatedWorkspaces.workspaces as WorkspaceTeams[];

/** Apply only after the caller's existing device visibility filter. */
export function vmRecoveryForDevice(deviceId: string) {
  const device = normalizeManagedDeviceRegistry(managedRegistry).find(entry => entry.deviceId === deviceId);
  const assignments = workspaces.flatMap(workspace => workspace.deviceAssignments ?? [])
    .filter(entry => entry.primaryLaptopDeviceId === deviceId);
  if (!device || device.runtimeTarget === 'host' || !device.vmName || !['mac', 'win'].includes(device.platform) ||
      device.remoteAccess?.enabled === false || assignments.length !== 1) return undefined;
  return { employeeId: assignments[0].employeeId, agentId: assignments[0].agentId, pollIntervalSeconds: 60 as const };
}

export function isRetiredEmployeeDevice(deviceId: string): boolean {
  return workspaces.some(workspace => workspace.retiredEmployeeDeviceIds?.includes(deviceId));
}
