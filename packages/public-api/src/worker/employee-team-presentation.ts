import generatedWorkspaces from '../../../pipeline-app/data/generated-enterprise-workspaces.json';
import managedRegistry from '../../../pipeline-app/data/managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';

type Team = { id: string; name: string; managerDeviceId: string; icDeviceIds: string[] };
type WorkspaceTeams = {
  workspaceId?: string;
  deviceAssignments?: Array<{ employeeId: string; agentId: string; primaryLaptopDeviceId: string }>;
  employeeProfiles?: Array<{ id: string; shortDescription?: string; examplePhrases?: string[] }>;
 employeeTeams?: Team[]; retiredEmployeeDeviceIds?: string[] };
const workspaces = generatedWorkspaces.workspaces as WorkspaceTeams[];

/** Presentation only, applied after the existing user/device authorization filter. */
export function employeeTeamForDevice(deviceId: string) {
  const matches = workspaces.flatMap(workspace => workspace.employeeTeams ?? [])
    .filter(team => team.managerDeviceId === deviceId || team.icDeviceIds.includes(deviceId));
  if (matches.length !== 1) return undefined;
  const team = matches[0];
  return { id: team.id, name: team.name,
    role: team.managerDeviceId === deviceId ? 'Manager' as const : 'IC' as const };
}

/** Apply only after the caller's existing device visibility filter. */
export function vmRecoveryForDevice(deviceId: string) {
  if (!employeeTeamForDevice(deviceId)) return undefined;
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

export function employeeProfileForWorkspace(deviceId: string, workspaceId: string) {
  const workspace = workspaces.find(entry => entry.workspaceId === workspaceId);
  const assignment = workspace?.deviceAssignments?.find(entry => entry.primaryLaptopDeviceId === deviceId);
  if (!assignment) return undefined;
  const profile = workspace?.employeeProfiles?.find(entry => entry.id === assignment.agentId);
  return { primaryAssistantAgentId: assignment.agentId,
    ...(profile?.examplePhrases?.length ? { primaryAssistantExamplePhrases: profile.examplePhrases } : {}),
    ...(profile?.shortDescription ? { primaryAssistantShortDescription: profile.shortDescription } : {}) };
}
